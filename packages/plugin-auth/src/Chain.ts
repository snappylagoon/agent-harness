import { AiErrorCode } from "@agent-harness/core";
import type { IClock } from "@agent-harness/core";
import type { IAuth, IAuthCredential, IAuthRefusal, IAuthResult, IAuthenticator } from "@agent-harness/sessions/auth/Authenticator";
import { AuthAuditKind } from "./Audit";
import type { AuthAuditSink } from "./Audit";
import { FailureCounter } from "./Lockout";
import type { LockoutLimit } from "./Lockout";
import { refusal } from "./Refusal";
import { parseApiToken } from "./Token";

export type AuthInit = {
  readonly clock: Pick<IClock, "now">;
  readonly lockout?: LockoutLimit;
  /** Told of every attempt (`auth.succeeded`, `auth.failed`); asked at each use. */
  readonly emit?: () => AuthAuditSink | null;
};

/**
 * The chain: the first authenticator that recognises the credential decides. A token that none recognises (a wrong shape, an
 * unknown kind) is `auth_invalid`, never a fall through to the next authenticator and never anonymous.
 *
 * Failures (`auth_invalid` only: an expired or revoked token was a right secret) are counted per source address and per token id
 * over a sliding window; a key that used its failures is refused `auth_invalid` without any authenticator running (no hashing).
 * Every attempt is an audit event, with the token id when its shape was right and never the token.
 */
export class Auth implements IAuth {
  private readonly failures: FailureCounter;

  constructor(
    private readonly chain: readonly IAuthenticator[],
    private readonly init: AuthInit,
  ) {
    this.failures = new FailureCounter(init.clock, init.lockout);
  }

  authenticators(): readonly string[] {
    return this.chain.map((authenticator) => authenticator.name);
  }

  private audit(event: Parameters<AuthAuditSink>[0]): void {
    try {
      this.init.emit?.()?.(event);
    } catch {
      // a listener that throws must not decide a login
    }
  }

  async authenticate(credential: IAuthCredential): Promise<IAuthResult | IAuthRefusal> {
    const tokenId = parseApiToken(credential.token)?.id ?? null;
    const source = credential.source ?? null;
    const keys = [...(source === null ? [] : [`source:${source}`]), ...(tokenId === null ? [] : [`token:${tokenId}`])];
    const fail = (code: IAuthRefusal["code"], lockedOut: boolean): IAuthRefusal => {
      this.audit({ kind: AuthAuditKind.Failed, at: this.init.clock.now().toISOString(), code, tokenId, source, lockedOut });
      return refusal(code);
    };
    if (keys.some((key) => this.failures.blocked(key))) {
      return fail(AiErrorCode.AuthInvalid, true);
    }
    const decider = this.chain.find((authenticator) => authenticator.recognises(credential));
    if (decider === undefined) {
      keys.forEach((key) => this.failures.record(key));
      return fail(AiErrorCode.AuthInvalid, false);
    }
    const result = await decider.authenticate(credential);
    if (!result.ok) {
      if (result.code === AiErrorCode.AuthInvalid) {
        keys.forEach((key) => this.failures.record(key));
      }
      return fail(result.code, false);
    }
    this.audit({
      kind: AuthAuditKind.Succeeded,
      at: this.init.clock.now().toISOString(),
      by: result.by,
      tokenId: result.tokenId,
      callerId: result.caller.id,
      tenant: result.tenant,
      source,
    });
    return result;
  }
}
