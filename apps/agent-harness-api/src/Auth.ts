import { Scope, WireErrorCode } from "@agent-harness/protocol";
import type { AiCaller } from "@agent-harness/core";
import type { IHost } from "@agent-harness/host";
import type { ITokenLimits } from "@agent-harness/sessions/auth/Authenticator";

import { ApiError } from "./Errors";

/** Who is calling: what a token resolved to. Never a param of a method. */
export type ApiCaller = {
  readonly caller: AiCaller;
  readonly tenant: string;
  /** The scopes the token carries (`*` is all); a token only narrows what the caller's access policy allows. */
  readonly scopes: readonly string[];
  /** The token's id (never the token), or null (the launch token). */
  readonly tokenId?: string | null;
  /** The token's limits on the model API (the /api/v1 routes pass them to host.modelApi); absent: unlimited. */
  readonly limits?: ITokenLimits | null;
};

/** The caller of a program that is its own server: everything the access policy allows. */
export const localCaller = (caller: AiCaller, tenant: string): ApiCaller => ({ caller, tenant, scopes: [Scope.Any], tokenId: null });

/** Protected harness APIs serve one fixed Host tenant. Model/provider routes carry their own tenant context instead. */
export function admitHostTenant(host: Pick<IHost, "tenant">, caller: ApiCaller): void {
  if (caller.tenant !== host.tenant) {
    throw new ApiError(WireErrorCode.ForbiddenScope, "this token cannot access this Host");
  }
}

/** Whether a token with `granted` scopes may call a method that declares `needed` (docs/PROTOCOL.md, "Scopes"). */
export function scopeAllows(granted: readonly string[], needed: string): boolean {
  return needed === Scope.Public || needed === Scope.Any || granted.includes(Scope.Any) || granted.includes(needed);
}

/** The token of an `Authorization: Bearer <token>` header, or null. */
export function bearerToken(header: string | null): string | null {
  const match = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(header ?? "");
  return match === null ? null : match[1]!;
}

/**
 * A token to a caller, through the host's `auth` seam (the authenticators of docs/AUTH.md compare in constant time and count failures
 * per source). Every failure is `unauthenticated`: a missing seam refuses everything and says nothing of the configuration.
 */
export async function authenticate(host: IHost, token: string | null, source: string | null): Promise<ApiCaller> {
  if (token === null) {
    throw new ApiError(WireErrorCode.Unauthenticated, "a bearer token is required");
  }
  let result;
  try {
    result = await host.authenticate({ kind: "bearer", token, source });
  } catch {
    throw new ApiError(WireErrorCode.Unauthenticated, "authentication failed");
  }
  if (!result.ok) {
    throw new ApiError(WireErrorCode.Unauthenticated, "authentication failed", { reason: result.code });
  }
  return { caller: result.caller, tenant: result.tenant, scopes: result.scopes, tokenId: result.tokenId, limits: result.limits ?? null };
}
