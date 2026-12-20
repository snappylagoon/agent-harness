import { Scope, WireErrorCode } from "@agent-harness/protocol";
import type { AiCaller } from "@agent-harness/core";
import type { IHost } from "@agent-harness/host";
import type { ITokenLimits } from "@agent-harness/sessions/auth/Authenticator";

import { ApiError } from "./Errors";

export type ApiCaller = {
  readonly caller: AiCaller;
  readonly tenant: string;
  readonly scopes: readonly string[];
  readonly tokenId?: string | null;
  readonly limits?: ITokenLimits | null;
};

export const localCaller = (caller: AiCaller, tenant: string): ApiCaller => ({ caller, tenant, scopes: [Scope.Any], tokenId: null });

export function admitHostTenant(host: Pick<IHost, "tenant">, caller: ApiCaller): void {
  if (caller.tenant !== host.tenant) {
    throw new ApiError(WireErrorCode.ForbiddenScope, "this token cannot access this Host");
  }
}

export function scopeAllows(granted: readonly string[], needed: string): boolean {
  return needed === Scope.Public || needed === Scope.Any || granted.includes(Scope.Any) || granted.includes(needed);
}

export function bearerToken(header: string | null): string | null {
  const match = /^Bearer[ \t]+(\S+)[ \t]*$/i.exec(header ?? "");
  return match === null ? null : match[1]!;
}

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
