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
  readonly emit?: () => AuthAuditSink | null;
};

export class Auth implements IAuth {
  private readonly failures: FailureCounter;

  private readonly chain: IAuthenticator[];

  constructor(
    chain: readonly IAuthenticator[],
    private readonly init: AuthInit,
  ) {
    this.chain = [...chain];
    this.failures = new FailureCounter(init.clock, init.lockout);
  }

  authenticators(): readonly string[] {
    return this.chain.map((authenticator) => authenticator.name);
  }

  /** Appends an authenticator after the ones that exist. The first one that recognises a credential still decides. Returns the remover. */
  addAuthenticator(authenticator: IAuthenticator): () => void {
    this.chain.push(authenticator);
    return () => {
      const at = this.chain.indexOf(authenticator);
      if (at >= 0) this.chain.splice(at, 1);
    };
  }

  private audit(event: Parameters<AuthAuditSink>[0]): void {
    try {
      this.init.emit?.()?.(event);
    } catch {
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
