import { AiCallerSchema, AiErrorCode } from "@agent-harness/core";
import type { IClock } from "@agent-harness/core";
import type { IAuthCredential, IAuthRefusal, IAuthResult, IAuthenticator } from "@agent-harness/sessions/auth/Authenticator";
import type { ISessionUnitOfWork } from "@agent-harness/sessions";
import { requirePeppers } from "./Pepper";
import type { PepperSource } from "./Pepper";
import { refusal } from "./Refusal";
import { LAUNCH_TOKEN_ID, parseApiToken, verifyTokenSecret } from "./Token";

/** A short unit: opens, runs `work`, commits, releases. The host supplies it; the authenticator never holds a unit. */
export type WithUnit = <T>(work: (uow: ISessionUnitOfWork) => Promise<T>) => Promise<T>;

/** `last_used_at` is written at most this often per token. */
export const TOUCH_EVERY_SECONDS = 60;

/** A hash to compare against when the id is unknown, so that an unknown id and a wrong secret cost the same. */
const NO_HASH = "0".repeat(64);

export type DatabaseAuthenticatorInit = {
  readonly withUnit: () => WithUnit | null;
  readonly peppers: PepperSource;
  readonly clock: Pick<IClock, "now">;
};

/** The `database` authenticator: the `api_tokens` table, by public id, then a constant-time compare of the keyed hash under every pepper version. */
export class DatabaseAuthenticator implements IAuthenticator {
  readonly name = "database";

  constructor(private readonly init: DatabaseAuthenticatorInit) {}

  recognises(credential: IAuthCredential): boolean {
    const parsed = parseApiToken(credential.token);
    return parsed !== null && parsed.id !== LAUNCH_TOKEN_ID;
  }

  async authenticate(credential: IAuthCredential): Promise<IAuthResult | IAuthRefusal> {
    const parsed = parseApiToken(credential.token);
    const withUnit = this.init.withUnit();
    if (withUnit === null) {
      throw new Error("the database authenticator has no store: it is connected by the host");
    }
    if (parsed === null) {
      return refusal(AiErrorCode.AuthInvalid);
    }
    const peppers = await requirePeppers(this.init.peppers);
    const row = await withUnit(async (uow) => await uow.apiTokens.getForAuth(parsed.id));
    const expected = row?.secretHash ?? NO_HASH;
    // every version is tried, none is skipped once one matched: the time does not say which
    let matched = false;
    for (const pepper of peppers) {
      matched = verifyTokenSecret(parsed.secret, pepper.value, expected) || matched;
    }
    if (row === null || !matched) {
      return refusal(AiErrorCode.AuthInvalid);
    }
    const now = this.init.clock.now();
    if (row.revokedAt !== null) {
      return refusal(AiErrorCode.TokenRevoked);
    }
    if (row.expiresAt !== null && row.expiresAt.getTime() <= now.getTime()) {
      return refusal(AiErrorCode.TokenExpired);
    }
    if (row.lastUsedAt === null || now.getTime() - row.lastUsedAt.getTime() >= TOUCH_EVERY_SECONDS * 1000) {
      await withUnit(async (uow) => await uow.apiTokens.touch(row.id, now));
    }
    return {
      ok: true,
      caller: AiCallerSchema.parse({ id: row.callerId, name: row.callerName, kind: row.callerKind }),
      tenant: row.tenant,
      scopes: [...row.scopes],
      tokenId: row.id,
      ...(row.requestsPerMinute === null && row.maxOutputTokens === null && row.allowedModels === null && row.dailyUsd === null
        ? {}
        : { limits: { requestsPerMinute: row.requestsPerMinute, maxOutputTokens: row.maxOutputTokens, allowedModels: row.allowedModels, dailyUsd: row.dailyUsd } }),
      by: this.name,
    };
  }
}
