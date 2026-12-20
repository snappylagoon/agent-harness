import type { AiCaller } from "@agent-harness/core";


export interface IAuthCredential {
  readonly kind: "bearer";
  readonly token: string;
  readonly source?: string | null;
}

export type AuthScope = string;

export interface ITokenLimits {
  readonly requestsPerMinute: number | null;
  readonly maxOutputTokens: number | null;
  readonly allowedModels: readonly string[] | null;
  readonly dailyUsd: number | null;
}

export interface IAuthResult {
  readonly ok: true;
  readonly caller: AiCaller;
  readonly tenant: string;
  readonly scopes: readonly AuthScope[];
  readonly tokenId: string | null;
  readonly limits?: ITokenLimits;
  readonly by: string;
}

export type AuthRefusalCode = "auth_invalid" | "token_expired" | "token_revoked";

export interface IAuthRefusal {
  readonly ok: false;
  readonly code: AuthRefusalCode;
  readonly message: string;
}

export interface IAuthenticator {
  readonly name: string;
  recognises(credential: IAuthCredential): boolean;
  authenticate(credential: IAuthCredential): Promise<IAuthResult | IAuthRefusal>;
}

export interface IAuth {
  authenticate(credential: IAuthCredential): Promise<IAuthResult | IAuthRefusal>;
  authenticators(): readonly string[];
}
