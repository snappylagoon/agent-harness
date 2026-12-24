import { z } from "zod";

import { AiCallerKind, AiErrorCode } from "@agent-harness/core";
import type { IClock } from "@agent-harness/core";
import { Service, definePlugin, liveClock } from "@agent-harness/kernel";
import type { Context, IAuthService, ISecretsService } from "@agent-harness/kernel";
import type { ApiTokenInfo, ISessionUnitOfWork } from "@agent-harness/sessions";
import { newApiTokenRecord } from "@agent-harness/sessions";
import type { IAuth, ITokenLimits } from "@agent-harness/sessions/auth/Authenticator";
import type { IAuthenticator } from "@agent-harness/sessions/auth/Authenticator";
import type { ISecretStore } from "@agent-harness/sessions/secrets/SecretStore";
import { AuthAuditKind } from "./Audit";
import type { AuthAuditEvent, AuthAuditSink } from "./Audit";
import { Auth } from "./Chain";
import { DatabaseAuthenticator } from "./Database";
import type { WithUnit } from "./Database";
import { DEFAULT_LOCKOUT } from "./Lockout";
import { LaunchAuthenticator } from "./Launch";
import { pepperRefsOf, pepperSourceOf, requirePeppers } from "./Pepper";
import type { PepperRefs, PepperSource } from "./Pepper";
import { AuthError } from "./Refusal";
import { StaticAuthenticator, StaticRowSchema } from "./Static";
import { newApiToken, hashTokenSecret } from "./Token";

export const AuthOptionsSchema = z.strictObject({
  database: z.boolean().optional(),
  static: z.array(StaticRowSchema).optional(),
  launch: z.strictObject({ tokenEnv: z.string().min(1), tenant: z.string().min(1) }).optional(),
  pepperRef: z.union([z.string().min(1), z.array(z.strictObject({ version: z.number().int().nonnegative(), ref: z.string().min(1) })).min(1)]).optional(),
  lockout: z.strictObject({ failures: z.number().int().positive(), windowSeconds: z.number().positive() }).optional(),
});
export type AuthOptions = z.input<typeof AuthOptionsSchema>;

export type AuthInjected = {
  readonly peppers?: PepperSource;
  readonly env?: NodeJS.ProcessEnv;
};

export type AuthPluginOptions = (AuthOptions & AuthInjected) | IAuth | { readonly auth: IAuth } | { readonly source: () => IAuth };

function isSourced(options: AuthPluginOptions): options is { readonly source: () => IAuth } {
  return typeof (options as { source?: unknown }).source === "function";
}

function isAuth(options: AuthPluginOptions): options is IAuth {
  return typeof (options as Partial<IAuth>).authenticate === "function";
}

function isWrapped(options: AuthPluginOptions): options is { readonly auth: IAuth } {
  return !isAuth(options) && "auth" in options && isAuth((options as { auth: AuthPluginOptions }).auth);
}

export type AuthRuntime = {
  readonly withUnit: WithUnit;
  readonly emit: AuthAuditSink;
};

export type AuthFacts = {
  readonly authenticators: readonly string[];
  readonly pepper: "set" | "missing" | "not needed";
  readonly pepperError: string | null;
  readonly pepperRefs: readonly string[];
  readonly database: boolean;
  readonly staticExpired: readonly string[];
  readonly launchConfigured: boolean | null;
};

export type IssueApiTokenInput = {
  readonly tenant: string;
  readonly callerId: string;
  readonly callerKind?: AiCallerKindValue;
  readonly callerName?: string | null;
  readonly name: string;
  readonly scopes: readonly string[];
  readonly createdBy: string;
  readonly expiresAt?: Date | null;
  readonly limits?: Partial<ITokenLimits>;
};
type AiCallerKindValue = (typeof AiCallerKind)[keyof typeof AiCallerKind];

const SCOPE = /^[A-Za-z0-9_.:*-]+$/;

export class AuthService extends Service implements IAuthService {
  readonly auth: IAuth;

  private runtime: AuthRuntime | null = null;

  private readonly peppers: PepperSource;

  private readonly refs: readonly string[];

  private readonly clock: Pick<IClock, "now">;

  private readonly database: DatabaseAuthenticator | null = null;

  private readonly statics: StaticAuthenticator | null = null;

  private readonly launch: LaunchAuthenticator | null = null;

  constructor(ctx: Context, options: AuthPluginOptions) {
    super(ctx, "auth");
    this.clock = liveClock(ctx);
    const secrets = (): ISecretStore | null => ((ctx.get("secrets") as ISecretsService | undefined)?.store as ISecretStore | undefined) ?? null;
    if (isSourced(options)) {
      this.auth = options.source();
      this.peppers = async () => [];
      this.refs = [];
      return;
    }
    if (isAuth(options) || isWrapped(options)) {
      this.auth = isAuth(options) ? options : options.auth;
      this.peppers = async () => [];
      this.refs = [];
      return;
    }
    const { peppers, env, ...row } = options;
    const given = AuthOptionsSchema.parse(row);
    this.refs = pepperRefsOf(given.pepperRef as PepperRefs | undefined).map((item) => item.ref);
    this.peppers = peppers ?? pepperSourceOf({ refs: given.pepperRef as PepperRefs | undefined, store: secrets, ...(env === undefined ? {} : { env }) });
    const chain: IAuthenticator[] = [];
    if (given.launch !== undefined) {
      this.launch = new LaunchAuthenticator(given.launch, env);
      chain.push(this.launch);
    }
    if (given.static !== undefined && given.static.length > 0) {
      this.statics = new StaticAuthenticator({ rows: given.static, peppers: this.peppers, clock: this.clock });
      chain.push(this.statics);
    }
    if (given.database === true) {
      this.database = new DatabaseAuthenticator({ withUnit: () => this.runtime?.withUnit ?? null, peppers: this.peppers, clock: this.clock });
      chain.push(this.database);
    }
    this.auth = new Auth(chain, { clock: this.clock, lockout: given.lockout ?? DEFAULT_LOCKOUT, emit: () => this.runtime?.emit ?? null });
  }

  get authenticators(): readonly string[] {
    return this.auth.authenticators();
  }

  /** Extends the chain with one more authenticator (appended last). Returns the remover. */
  addAuthenticator(authenticator: IAuthenticator): () => void {
    if (!(this.auth instanceof Auth)) {
      throw new Error("the auth seam was given a prebuilt auth: its chain cannot be extended");
    }
    return this.auth.addAuthenticator(authenticator);
  }

  connect(runtime: AuthRuntime): void {
    this.runtime = runtime;
  }

  audit(event: AuthAuditEvent): void {
    try {
      this.runtime?.emit(event);
    } catch {
    }
  }

  async assertReady(): Promise<void> {
    if (this.database !== null || this.statics !== null) {
      await requirePeppers(this.peppers);
    }
  }

  get hasDatabase(): boolean {
    return this.database !== null;
  }

  async facts(): Promise<AuthFacts> {
    const needed = this.database !== null || this.statics !== null;
    let pepper: AuthFacts["pepper"] = "not needed";
    let pepperError: string | null = null;
    if (needed) {
      try {
        await requirePeppers(this.peppers);
        pepper = "set";
      } catch (error) {
        pepper = "missing";
        pepperError = error instanceof Error ? error.message : "the pepper could not be read";
      }
    }
    return {
      authenticators: this.authenticators,
      pepper,
      pepperError,
      pepperRefs: this.refs,
      database: this.database !== null,
      staticExpired: this.statics?.expiredIds() ?? [],
      launchConfigured: this.launch?.configured ?? null,
    };
  }

  async issueToken(uow: ISessionUnitOfWork, input: IssueApiTokenInput): Promise<{ readonly token: string; readonly record: ApiTokenInfo; readonly event: AuthAuditEvent }> {
    if (this.database === null) {
      throw new AuthError(AiErrorCode.AuthNotConfigured, "the auth seam has no database authenticator: tokens cannot be made");
    }
    if (input.name.trim() === "" || input.callerId.trim() === "" || input.scopes.length === 0 || !input.scopes.every((scope) => SCOPE.test(scope))) {
      throw new AuthError(AiErrorCode.InvalidRequest, "a token needs a name, a caller id and scopes (letters, digits and _ . : * -)");
    }
    const now = this.clock.now();
    if (input.expiresAt != null && input.expiresAt.getTime() <= now.getTime()) {
      throw new AuthError(AiErrorCode.InvalidRequest, "expiresAt is already past");
    }
    const [pepper] = await requirePeppers(this.peppers);
    const made = newApiToken();
    const row = newApiTokenRecord({
      id: made.id,
      tenant: input.tenant,
      callerId: input.callerId,
      callerKind: input.callerKind ?? AiCallerKind.Service,
      callerName: input.callerName ?? null,
      name: input.name,
      secretHash: hashTokenSecret(made.secret, pepper!.value),
      pepperVersion: pepper!.version,
      scopes: [...input.scopes],
      createdBy: input.createdBy,
      createdAt: now,
      expiresAt: input.expiresAt ?? null,
      requestsPerMinute: input.limits?.requestsPerMinute ?? null,
      maxOutputTokens: input.limits?.maxOutputTokens ?? null,
      allowedModels: input.limits?.allowedModels == null ? null : [...input.limits.allowedModels],
      dailyUsd: input.limits?.dailyUsd ?? null,
    });
    await uow.apiTokens.create(row);
    const { secretHash: _hash, ...record } = row;
    return {
      token: made.token,
      record,
      event: { kind: AuthAuditKind.TokenCreated, at: now.toISOString(), tokenId: row.id, tenant: row.tenant, callerId: row.callerId, createdBy: input.createdBy, scopes: [...row.scopes] },
    };
  }

  async revokeToken(uow: ISessionUnitOfWork, input: { readonly tenant: string; readonly tokenId: string; readonly revokedBy: string }): Promise<AuthAuditEvent> {
    const mine = (await uow.apiTokens.list(input.tenant)).some((token) => token.id === input.tokenId);
    if (!mine) {
      throw new AuthError(AiErrorCode.TokenNotFound, "no such token in this tenant");
    }
    const now = this.clock.now();
    await uow.apiTokens.revoke(input.tokenId, now);
    return { kind: AuthAuditKind.TokenRevoked, at: now.toISOString(), tokenId: input.tokenId, tenant: input.tenant, revokedBy: input.revokedBy };
  }
}

export function liveAuth(ctx: Context): IAuth | null {
  return (ctx.get("auth") as AuthService | undefined)?.auth ?? null;
}

export default definePlugin<AuthPluginOptions>({
  name: "auth",
  capabilities: [],
  apply(ctx, options) {
    new AuthService(ctx, options);
  },
});
