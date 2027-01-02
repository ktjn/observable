#!/usr/bin/env python3
"""Manage Observable tenants via the control-plane HTTP API.

list    List tenants from GET /v1/tenants.
create  Create a tenant via POST /v1/tenants.

Credentials are read exclusively from environment variables, never argv:
  OBSERVABLE_API_KEY        Sent as Authorization: Bearer <key>
  OBSERVABLE_SESSION_TOKEN  Sent as Cookie: session=<token>

Usage:
  scripts/tenant.py list --url http://observable.example.lan
  scripts/tenant.py create --url http://observable.example.lan --name home
"""
from __future__ import annotations

import argparse
import json
import os
import sys
import urllib.error
import urllib.request
import uuid


def uuid_arg(value: str) -> str:
    try:
        return str(uuid.UUID(value))
    except ValueError:
        raise argparse.ArgumentTypeError("owner-user-id must be a UUID") from None


def positive_int(value: str) -> int:
    parsed = int(value)
    if parsed < 1:
        raise argparse.ArgumentTypeError("must be a positive integer")
    return parsed


def auth_headers() -> dict[str, str]:
    api_key = os.environ.get("OBSERVABLE_API_KEY", "").strip()
    if api_key:
        return {"Authorization": f"Bearer {api_key}"}
    session = os.environ.get("OBSERVABLE_SESSION_TOKEN", "").strip()
    if session:
        return {"Cookie": f"session={session}"}
    return {}


def request_json(
    method: str,
    url: str,
    headers: dict[str, str],
    payload: dict | None = None,
) -> tuple[int, str]:
    data = json.dumps(payload).encode("utf-8") if payload is not None else None
    req_headers = {"Accept": "application/json", **headers}
    if data is not None:
        req_headers["Content-Type"] = "application/json"
    req = urllib.request.Request(url, data=data, headers=req_headers, method=method)
    try:
        with urllib.request.urlopen(req, timeout=30) as resp:
            return resp.status, resp.read().decode("utf-8")
    except urllib.error.HTTPError as err:
        return err.code, err.read().decode("utf-8", errors="replace")


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)

    p_list = sub.add_parser("list", help="List tenants")
    p_list.add_argument("--url", required=True, help="Observable base URL")

    p_create = sub.add_parser("create", help="Create a tenant")
    p_create.add_argument("--url", required=True, help="Observable base URL")
    p_create.add_argument("--name", required=True, help="Tenant name (1-64 chars)")
    p_create.add_argument("--retention-days", type=positive_int, default=None)
    p_create.add_argument("--ingest-quota", type=positive_int, default=None)
    p_create.add_argument("--owner-user-id", type=uuid_arg, default=None)

    args = ap.parse_args(argv)
    base_url = args.url.rstrip("/")
    headers = auth_headers()

    if args.cmd == "list":
        status, body = request_json("GET", f"{base_url}/v1/tenants", headers)
    else:
        if not headers:
            print(
                "error: set OBSERVABLE_API_KEY or OBSERVABLE_SESSION_TOKEN in the environment",
                file=sys.stderr,
            )
            return 2
        payload: dict[str, object] = {"name": args.name}
        if args.retention_days is not None:
            payload["retention_days"] = args.retention_days
        if args.ingest_quota is not None:
            payload["ingest_quota_per_sec"] = args.ingest_quota
        if args.owner_user_id is not None:
            payload["owner_user_id"] = args.owner_user_id
        status, body = request_json("POST", f"{base_url}/v1/tenants", headers, payload)

    if status < 200 or status >= 300:
        detail = f": {body.strip()}" if body.strip() else ""
        print(f"error: HTTP {status}{detail}", file=sys.stderr)
        return 1

    print(body)
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
