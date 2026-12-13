import type { ApiToken, ApiTokenInfo } from "../records";

/**
 * `IApiTokens`: the tokens of the `auth` seam (`api_tokens`, docs/AUTH.md). It only stores; whether the caller may make or
 * revoke a token is the host's check, made first.
 */
export interface IApiTokens {
  /** Store a token; `createdAt` is set when null. */
  create(token: ApiToken): Promise<void>;

  /** The token with its hash, by its public id: for the authenticator only. Null when there is none. */
  getForAuth(id: string): Promise<ApiToken | null>;

  /** The tenant's tokens, oldest first, as metadata (never the hash); `callerId` narrows to one caller's. */
  list(tenant: string, options?: { readonly callerId?: string }): Promise<ApiTokenInfo[]>;

  /** Note that the token was used at `at`. */
  touch(id: string, at: Date): Promise<void>;

  /** Revoke the token (the first revocation stands). True when a live token was revoked now. */
  revoke(id: string, at: Date): Promise<boolean>;
}
