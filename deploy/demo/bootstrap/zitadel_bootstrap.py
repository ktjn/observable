from __future__ import annotations

import base64
import json
import os
import shutil
import subprocess
import tempfile
import time
import urllib.error
import urllib.parse
import urllib.request
from pathlib import Path

from config import atomic_write_text


def _b64url(data: bytes) -> str:
    return base64.urlsafe_b64encode(data).rstrip(b"=").decode("ascii")


def prepare_zitadel_config(
    *,
    data_dir: Path,
    run_dir: Path,
    admin_password: str,
    zitadel_uid: int,
    zitadel_gid: int,
) -> Path:
    """Render Zitadel first-instance initialization YAML with generated admin password."""
    z_data = data_dir / "zitadel"
    z_data.mkdir(parents=True, exist_ok=True)
    if os.name == "posix":
        shutil.chown(z_data, user=zitadel_uid, group=zitadel_gid)
        os.chmod(z_data, 0o750)

    steps_path = run_dir / "zitadel-first-instance.yaml"
    escaped_pw = admin_password.replace("\\", "\\\\").replace('"', '\\"')
    steps_path.write_text(
        "\n".join(
            [
                "FirstInstance:",
                "  InstanceName: Observable Demo",
                f"  MachineKeyPath: {z_data / 'sa-key.json'}",
                "  Org:",
                "    Name: Observable",
                "    Machine:",
                "      Machine:",
                "        UserName: bootstrap-sa",
                "        Name: Bootstrap Service Account",
                "      MachineKey:",
                "        Type: 1",
                '        ExpirationDate: "2099-01-01T00:00:00Z"',
                "    Human:",
                "      UserName: admin",
                "      FirstName: Demo",
                "      LastName: Admin",
                "      Email:",
                "        Address: admin@dev.observable",
                "        IsEmailVerified: true",
                f'      Password: "{escaped_pw}"',
                "      PasswordChangeRequired: false",
                "",
            ]
        ),
        encoding="utf-8",
    )
    if os.name == "posix":
        shutil.chown(steps_path, user=zitadel_uid, group=zitadel_gid)
        os.chmod(steps_path, 0o600)
    return steps_path


def _http_json(
    method: str,
    url: str,
    *,
    host_header: str,
    token: str | None = None,
    payload: dict | None = None,
    form: dict[str, str] | None = None,
) -> dict:
    headers = {"Host": host_header, "X-Forwarded-Host": host_header}
    data: bytes | None = None
    if token:
        headers["Authorization"] = f"Bearer {token}"
    if payload is not None:
        headers["Content-Type"] = "application/json"
        data = json.dumps(payload).encode("utf-8")
    elif form is not None:
        headers["Content-Type"] = "application/x-www-form-urlencoded"
        data = urllib.parse.urlencode(form).encode("utf-8")

    last_err: Exception | None = None
    for _ in range(30):
        req = urllib.request.Request(url, data=data, headers=headers, method=method)
        try:
            with urllib.request.urlopen(req, timeout=10) as resp:
                raw = resp.read().decode("utf-8")
                return json.loads(raw) if raw.strip() else {}
        except (urllib.error.HTTPError, urllib.error.URLError) as exc:
            last_err = exc
            time.sleep(2)
    raise RuntimeError(f"Zitadel API request {method} {url} failed: {last_err}")


def _sign_jwt_rs256(header_json: str, payload_json: str, pem_key: str) -> str:
    signing_input = f"{_b64url(header_json.encode('utf-8'))}.{_b64url(payload_json.encode('utf-8'))}"
    with tempfile.NamedTemporaryFile("w", encoding="utf-8", delete=False) as key_file:
        key_file.write(pem_key)
        key_path = key_file.name
    try:
        sig = subprocess.run(
            ["openssl", "dgst", "-sha256", "-sign", key_path],
            input=signing_input.encode("utf-8"),
            check=True,
            capture_output=True,
        ).stdout
    finally:
        Path(key_path).unlink(missing_ok=True)
    return f"{signing_input}.{_b64url(sig)}"


def bootstrap_zitadel_oidc(
    *,
    data_dir: Path,
    public_url: str,
    public_host: str,
    public_port: int,
    admin_password: str,
) -> str:
    """Provision the Observable OIDC application in Zitadel and persist its client_id."""
    z_data = data_dir / "zitadel"
    key_file = z_data / "sa-key.json"
    client_id_file = z_data / "client_id"

    deadline = time.monotonic() + 120.0
    while not (key_file.is_file() and key_file.stat().st_size > 0):
        if time.monotonic() >= deadline:
            raise RuntimeError(f"Timed out waiting for Zitadel service account key at {key_file}")
        time.sleep(1)

    key_data = json.loads(key_file.read_text(encoding="utf-8"))
    key_id = key_data["keyId"]
    sa_user_id = key_data["userId"]
    pem_key = key_data["key"]

    base = "http://127.0.0.1:8082"
    host_header = f"{public_host}:{public_port}" if public_port not in (80, 443) else public_host

    now = int(time.time())
    jwt_token = _sign_jwt_rs256(
        json.dumps({"alg": "RS256", "kid": key_id}),
        json.dumps(
            {
                "iss": sa_user_id,
                "sub": sa_user_id,
                "aud": [public_url],
                "iat": now,
                "exp": now + 3600,
            }
        ),
        pem_key,
    )

    token_resp = _http_json(
        "POST",
        f"{base}/oauth/v2/token",
        host_header=host_header,
        form={
            "grant_type": "urn:ietf:params:oauth:grant-type:jwt-bearer",
            "scope": "openid urn:zitadel:iam:org:project:id:zitadel:aud",
            "assertion": jwt_token,
        },
    )
    access_token = token_resp.get("access_token")
    if not access_token:
        raise RuntimeError("Zitadel JWT-bearer exchange did not return access_token")

    _http_json(
        "PUT",
        f"{base}/v2/features/instance",
        host_header=host_header,
        token=access_token,
        payload={"loginV2": {"enabled": False}},
    )

    users_resp = _http_json(
        "POST",
        f"{base}/management/v1/users/_search",
        host_header=host_header,
        token=access_token,
        payload={
            "queries": [
                {
                    "userNameQuery": {
                        "userName": "admin@observable.localhost",
                        "method": "TEXT_QUERY_METHOD_EQUALS",
                    }
                }
            ]
        },
    )
    users = users_resp.get("result") or []
    if users:
        admin_user_id = users[0]["id"]
        _http_json(
            "POST",
            f"{base}/management/v1/users/{admin_user_id}/password",
            host_header=host_header,
            token=access_token,
            payload={"password": admin_password, "noChangeRequired": True},
        )

    projects_resp = _http_json(
        "POST",
        f"{base}/management/v1/projects/_search",
        host_header=host_header,
        token=access_token,
        payload={
            "queries": [
                {
                    "nameQuery": {
                        "name": "Observable",
                        "method": "TEXT_QUERY_METHOD_EQUALS",
                    }
                }
            ]
        },
    )
    projects = projects_resp.get("result") or []
    if projects:
        project_id = projects[0]["id"]
    else:
        created_proj = _http_json(
            "POST",
            f"{base}/management/v1/projects",
            host_header=host_header,
            token=access_token,
            payload={"name": "Observable"},
        )
        project_id = created_proj["id"]

    redirect_uri = f"{public_url}/auth/callback"
    logout_uri = f"{public_url}/login"

    apps_resp = _http_json(
        "POST",
        f"{base}/management/v1/projects/{project_id}/apps/_search",
        host_header=host_header,
        token=access_token,
        payload={
            "queries": [
                {
                    "nameQuery": {
                        "name": "Observable Frontend",
                        "method": "TEXT_QUERY_METHOD_EQUALS",
                    }
                }
            ]
        },
    )
    apps = apps_resp.get("result") or []
    if not apps:
        app_resp = _http_json(
            "POST",
            f"{base}/management/v1/projects/{project_id}/apps/oidc",
            host_header=host_header,
            token=access_token,
            payload={
                "name": "Observable Frontend",
                "redirectUris": [redirect_uri],
                "responseTypes": ["RESPONSE_TYPE_CODE"],
                "grantTypes": ["GRANT_TYPE_AUTHORIZATION_CODE"],
                "appType": "OIDC_APP_TYPE_WEB",
                "authMethodType": "OIDC_AUTH_METHOD_TYPE_NONE",
                "postLogoutRedirectUris": [logout_uri],
                "devMode": True,
            },
        )
        oidc_client_id = app_resp["clientId"]
    else:
        app = apps[0]
        app_id = app["id"]
        oidc_cfg = app.get("oidcConfig") or {}
        oidc_client_id = oidc_cfg["clientId"]
        current_redirects = oidc_cfg.get("redirectUris") or []
        if current_redirects != [redirect_uri]:
            _http_json(
                "PUT",
                f"{base}/management/v1/projects/{project_id}/apps/{app_id}/oidc_config",
                host_header=host_header,
                token=access_token,
                payload={
                    "redirectUris": [redirect_uri],
                    "responseTypes": ["OIDC_RESPONSE_TYPE_CODE"],
                    "grantTypes": ["OIDC_GRANT_TYPE_AUTHORIZATION_CODE"],
                    "authMethodType": "OIDC_AUTH_METHOD_TYPE_NONE",
                    "postLogoutRedirectUris": [logout_uri],
                    "devMode": True,
                },
            )

    atomic_write_text(client_id_file, oidc_client_id, mode=0o644)
    return oidc_client_id
