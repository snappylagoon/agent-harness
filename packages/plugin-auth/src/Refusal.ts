import { AiErrorCode } from "@agent-harness/core";
import type { AuthRefusalCode, IAuthRefusal } from "@agent-harness/sessions/auth/Authenticator";

const MESSAGES: Readonly<Record<AuthRefusalCode, string>> = {
  [AiErrorCode.AuthInvalid]: "the token is not valid",
  [AiErrorCode.TokenExpired]: "the token has expired",
  [AiErrorCode.TokenRevoked]: "the token was revoked",
};

export function refusal(code: AuthRefusalCode): IAuthRefusal {
  return { ok: false, code, message: MESSAGES[code] };
}

export class AuthError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AuthError";
  }
}
