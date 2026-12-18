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

/**
 * What an `auth` row says: which authenticators run, and where the pepper is.
 *
 *     - id: auth
 *       module: "@agent-harness/plugin-auth/Auth"
 *       options:
 *         database: true
 *         static: [{ id: Ab12Cd34Ef56, hash: "hmac:v1:<hex>", caller: { id: ci, kind: service }, tenant: acme, scopes: ["sessions:read"] }]
 *         launch: { tokenEnv: AGENT_HARNESS_LAUNCH_TOKEN, tenant: default }
 *         pepperRef: "secret:env:AGENT_HARNESS_TOKEN_PEPPER"
 *
 * The chain is `launch`, `static`, `database` (the first that recognises the token decides). `pepperRef` is one reference, or
 * `[{ version: 2, ref }, { version: 1, ref }]` newest first during a rotation. With `database` or `static` and no pepper, the host
 * refuses to start (`secret_not_found` naming the reference).
 */
export const AuthOptionsSchema = z.strictObject({
  database: z.boolean().optional(),
  static: z.array(StaticRowSchema).optional(),
  launch: z.strictObject({ tokenEnv: z.string().min(1), tenant: z.string().min(1) }).optional(),
  pepperRef: z.union([z.string().min(1), z.array(z.strictObject({ version: z.number().int().nonnegative(), ref: z.string().min(1) })).min(1)]).optional(),
  lockout: z.strictObject({ failures: z.number().int().positive(), windowSeconds: z.number().positive() }).optional(),
});
export type AuthOptions = z.input<typeof AuthOptionsSchema>;

/** What cannot travel in a plugins file: given from code (a test, a program). */
export type AuthInjected = {
  /** Replaces the pepper source (default: `pepperRef` through the secrets store, else the environment). */
  readonly peppers?: PepperSource;
  /** The environment the launch token and the default pepper are read from (default `process.env`). */
  readonly env?: NodeJS.ProcessEnv;
};

/** What the plugin takes: row options (with what code injects), or (from the host's `auth` option) an `IAuth` already built, bare or as `{ auth }`. */
export type AuthPluginOptions = (AuthOptions & AuthInjected) | IAuth | { readonly auth: IAuth } | { readonly source: () => IAuth };

/** A function that returns the `IAuth`: the form that survives the plugin loader of the compiled app (it copies option values, so an instance loses its methods). */
function isSourced(options: AuthPluginOptions): options is { readonly source: () => IAuth } {
  return typeof (options as { source?: unknown }).source === "function";
}

function isAuth(options: AuthPluginOptions): options is IAuth {
  return typeof (options as Partial<IAuth>).authenticate === "function";
}

function isWrapped(options: AuthPluginOptions): options is { readonly auth: IAuth } {
  return !isAuth(options) && "auth" in options && isAuth((options as { auth: AuthPluginOptions }).auth);
}

/** What the host gives the seam once it has a store and an event stream. */
export type AuthRuntime = {
  readonly withUnit: WithUnit;
  readonly emit: AuthAuditSink;
};

/** What `doctor` reads of the seam. */
export type AuthFacts = {
  readonly authenticators: readonly string[];
  /** `set`; `missing` (the database or static authenticator has no pepper); `not needed` (neither runs, or an `IAuth` of your own). */
  readonly pepper: "set" | "missing" | "not needed";
  /** The error that says what is missing: the reference, never a value. */
  readonly pepperError: string | null;
  readonly pepperRefs: readonly string[];
  readonly database: boolean;
  /** Ids of static rows past their `expires_at`. */
  readonly staticExpired: readonly string[];
  /** False when the launch variable is empty; null when there is no launch authenticator. */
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
  /** Limits of the model API; left out: unlimited. */
  readonly limits?: Partial<ITokenLimits>;
};
type AiCallerKindValue = (typeof AiCallerKind)[keyof typeof AiCallerKind];

const SCOPE = /^[A-Za-z0-9_.:*-]+$/;

/** The `auth` seam: the chain of authenticators the server asks who is calling, and the pepper behind the hashes. */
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

  /** The host gives the seam its short units and its event stream; asked again after a plugin reload. */
  connect(runtime: AuthRuntime): void {
    this.runtime = runtime;
  }

  /** Tell the event stream (`token.created`, `token.revoked`: the host does it once the unit has committed). */
  audit(event: AuthAuditEvent): void {
    try {
      this.runtime?.emit(event);
    } catch {
      // a listener that throws must not undo a token
    }
  }

  /** Refuse to start without a pepper when the database or static authenticator is on: throws `SecretError` `secret_not_found` naming the reference. */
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

  /**
   * Make a token in `uow`: the hash under the first pepper, the row stored, the token returned once. The caller commits, then
   * tells the stream with the returned `event`.
   */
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

  /** Revoke a token of `tenant` (a token of another tenant is as good as not there): the event for the stream once the unit commits. */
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

/** The chain as it is now, or null while no `auth` plugin is mounted (no API authentication). */
export function liveAuth(ctx: Context): IAuth | null {
  return (ctx.get("auth") as AuthService | undefined)?.auth ?? null;
}

/** Plugin `auth`: provides the `auth` seam over the database, static and launch authenticators. */
export default definePlugin<AuthPluginOptions>({
  name: "auth",
  capabilities: [],
  apply(ctx, options) {
    new AuthService(ctx, options);
  },
});
