import { AiErrorCode } from "@agent-harness/core";
import type { AuthRefusalCode, IAuthRefusal } from "@agent-harness/sessions/auth/Authenticator";

/** What a refusal says: the code and nothing about which part of the token was wrong. */
const MESSAGES: Readonly<Record<AuthRefusalCode, string>> = {
  [AiErrorCode.AuthInvalid]: "the token is not valid",
  [AiErrorCode.TokenExpired]: "the token has expired",
  [AiErrorCode.TokenRevoked]: "the token was revoked",
};

export function refusal(code: AuthRefusalCode): IAuthRefusal {
  return { ok: false, code, message: MESSAGES[code] };
}

/** Typed errors of the token methods and of a seam that is not ready (never a message with a token in it). */
export class AuthError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = "AuthError";
  }
}
