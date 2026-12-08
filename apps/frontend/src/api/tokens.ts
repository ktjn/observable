import { dispatch } from "../runtime/requestTransport";

export interface TokenRecord {
  id: string;
  name: string;
  environment: string;
  created_at: string;
  revoked: boolean;
}

export interface TokenListResponse {
  tokens: TokenRecord[];
}

export interface CreateTokenRequest {
  name: string;
  environment: string;
}

export interface CreateTokenResponse extends TokenRecord {
  /** Plaintext token — returned once, never stored server-side. */
  plaintext: string;
}

export async function listTokens(_tenantId: string): Promise<TokenListResponse> {
  return dispatch<TokenListResponse>({ method: "GET", path: "/v1/tokens" });
}

export async function createToken(_tenantId: string, body: CreateTokenRequest): Promise<CreateTokenResponse> {
  return dispatch<CreateTokenResponse>({
    method: "POST",
    path: "/v1/tokens",
    body,
  });
}

export async function revokeToken(_tenantId: string, id: string): Promise<void> {
  await dispatch({ method: "DELETE", path: `/v1/tokens/${id}` });
}

export async function renewToken(_tenantId: string, id: string): Promise<CreateTokenResponse> {
  return dispatch<CreateTokenResponse>({
    method: "POST",
    path: `/v1/tokens/${id}/renew`,
  });
}

export async function restoreToken(_tenantId: string, id: string): Promise<void> {
  await dispatch({ method: "POST", path: `/v1/tokens/${id}/restore` });
}

export async function deleteToken(_tenantId: string, id: string): Promise<void> {
  await dispatch({ method: "DELETE", path: `/v1/tokens/${id}/permanent` });
}
