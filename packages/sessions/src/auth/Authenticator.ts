import type { AiCaller } from "@agent-harness/core";

/**
 * The auth port (docs/specs/AUTH_AND_SECRETS_PLAN.md, Part A): who is calling.
 *
 * - **An authenticator turns a credential into a caller.** The API server hands it the bearer token of a REST request or of a
 *   WebSocket's first message; it answers the `AiCaller`, the tenant and the scopes the credential carries, or a refusal.
 *   The host's own methods keep taking a caller: authentication happens at the door, never inside the services.
 * - **A token only narrows.** `scopes` are intersected with what the caller's access policy already allows; a token never grants more.
 * - **Tokens are hashed, never stored.** A token looks like `agha_<id>_<secret>`; only a keyed hash of the secret is kept.
 */

/** What a caller presents. Only a bearer token exists today; the kind leaves room for others (a signed JWT, a client certificate). */
export interface IAuthCredential {
  readonly kind: "bearer";
  readonly token: string;
  /** Where it came from (an address), for failure counting and the audit event. Never a part of the answer. */
  readonly source?: string | null;
}

/** The scopes a token may carry; `*` is all. A method names the one it needs (docs/specs/PROTOCOL_CATALOGUE.md). */
export type AuthScope = string;

/** What a token may spend on the model API (docs/AUTH.md, "Model API seam"). Null on an axis: no limit. */
export interface ITokenLimits {
  readonly requestsPerMinute: number | null;
  readonly maxOutputTokens: number | null;
  /** Card ids or patterns (`*` matches any run of characters); null: any model. */
  readonly allowedModels: readonly string[] | null;
  readonly dailyUsd: number | null;
}

export interface IAuthResult {
  readonly ok: true;
  readonly caller: AiCaller;
  readonly tenant: string;
  readonly scopes: readonly AuthScope[];
  /** The id of the token (never the token), or null for a credential with none (the launch token). */
  readonly tokenId: string | null;
  /** The token's limits on the model API; absent or all null: unlimited (the static and launch credentials carry none). */
  readonly limits?: ITokenLimits;
  /** The authenticator that accepted it (`database`, `static`, `launch`, ...). */
  readonly by: string;
}

export type AuthRefusalCode = "auth_invalid" | "token_expired" | "token_revoked";

export interface IAuthRefusal {
  readonly ok: false;
  readonly code: AuthRefusalCode;
  readonly message: string;
}

export interface IAuthenticator {
  /** `database`, `static`, `launch`, `jwt`, ... */
  readonly name: string;
  /** Whether the credential has the shape this authenticator handles (so the first that recognises it decides, and an unknown token is a refusal, not a fall through). */
  recognises(credential: IAuthCredential): boolean;
  authenticate(credential: IAuthCredential): Promise<IAuthResult | IAuthRefusal>;
}

/** What the seam offers the server: the first authenticator that recognises the credential decides. */
export interface IAuth {
  authenticate(credential: IAuthCredential): Promise<IAuthResult | IAuthRefusal>;
  /** The authenticators in order (what `doctor` lists). */
  authenticators(): readonly string[];
}
