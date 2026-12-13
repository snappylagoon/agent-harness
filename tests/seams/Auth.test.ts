import { describe, expect, spyOn, test } from "bun:test";
import crypto from "node:crypto";

import { AiErrorCode } from "@agent-harness/core";
import { ManualClock } from "@agent-harness/core/Clock";
import {
  Auth,
  AuthAuditKind,
  DatabaseAuthenticator,
  LaunchAuthenticator,
  StaticAuthenticator,
  StaticRowSchema,
  constantTimeEqual,
  hashStaticToken,
  hashTokenSecret,
  newApiToken,
  parseApiToken,
  pepperSourceOf,
  verifyTokenSecret,
} from "@agent-harness/plugin-auth";
import type { AuthAuditEvent, IPepper, WithUnit } from "@agent-harness/plugin-auth";
import { newApiTokenRecord } from "@agent-harness/sessions";
import type { ApiToken } from "@agent-harness/sessions";
import type { IAuthCredential, IAuthenticator } from "@agent-harness/sessions/auth/Authenticator";
import { SecretError } from "@agent-harness/sessions/secrets/SecretStore";

// The auth seam's parts without a host: the token format and hash, the pepper, each authenticator, the chain and its lockout, the audit events.

const V1: IPepper = { version: 1, value: "pepper-one-0123456789" };
const V2: IPepper = { version: 2, value: "pepper-two-0123456789" };
const START = new Date("2031-05-06T07:08:09Z");

const bearer = (token: string, source: string | null = null): IAuthCredential => ({ kind: "bearer", token, source });

/** A table of tokens in memory behind the unit the authenticator is given. */
function memory(rows: ApiToken[] = []) {
  const table = new Map(rows.map((row) => [row.id, row]));
  const touched: string[] = [];
  const withUnit = (async (work: (uow: never) => Promise<unknown>) =>
    await work({
      apiTokens: {
        getForAuth: async (id: string) => table.get(id) ?? null,
        touch: async (id: string, at: Date) => {
          touched.push(id);
          table.get(id)!.lastUsedAt = at;
        },
      },
    } as never)) as WithUnit;
  return { table, touched, withUnit };
}

function stored(pepper: IPepper, extra: Partial<ApiToken> = {}) {
  const made = newApiToken();
  const row = newApiTokenRecord({
    id: made.id,
    tenant: "acme",
    callerId: "ci",
    callerKind: "service",
    name: "ci",
    secretHash: hashTokenSecret(made.secret, pepper.value),
    pepperVersion: pepper.version,
    scopes: ["sessions:read"],
    createdBy: "admin",
    ...extra,
  });
  return { made, row };
}

describe("the token format", () => {
  test("a new token has the shape, a public id that is never the reserved word, and parses back", () => {
    const made = newApiToken();
    expect(made.token).toMatch(/^agha_[A-Za-z0-9]{12}_[A-Za-z0-9_-]{43}$/);
    expect(made.id).not.toBe("launch");
    expect(parseApiToken(made.token)).toEqual({ id: made.id, secret: made.secret });
    expect(newApiToken().token).not.toBe(made.token);
  });

  const secret = "A".repeat(43);
  test.each([
    ["empty", ""],
    ["the prefix alone", "agha_"],
    ["another prefix", `xgha_Ab12Cd34Ef56_${secret}`],
    ["no secret", "agha_Ab12Cd34Ef56"],
    ["an id too short", `agha_Ab12_${secret}`],
    ["an id with a symbol", `agha_Ab12Cd34Ef5-_${secret}`],
    ["a secret too short", "agha_Ab12Cd34Ef56_abc"],
    ["a secret too long", `agha_Ab12Cd34Ef56_${secret}A`],
    ["a launch token with a short secret", "agha_launch_abc"],
  ])("%s is not a token", (_name, text) => {
    expect(parseApiToken(text)).toBeNull();
  });

  test("a secret with underscores and dashes is kept whole: the id has none, so the first underscore ends it", () => {
    const tricky = `_${"A".repeat(20)}_-${"b".repeat(19)}_`;
    expect(parseApiToken(`agha_Ab12Cd34Ef56_${tricky}`)).toEqual({ id: "Ab12Cd34Ef56", secret: tricky });
  });

  test("the reserved launch id parses with a launch-sized secret", () => {
    expect(parseApiToken("agha_launch_0123456789abcdef")).toEqual({ id: "launch", secret: "0123456789abcdef" });
  });
});

describe("the keyed hash", () => {
  test("it is deterministic, depends on the pepper, and verifies only the right secret and pepper", () => {
    const hash = hashTokenSecret("s", V1.value);
    expect(hash).toMatch(/^[0-9a-f]{64}$/);
    expect(hashTokenSecret("s", V1.value)).toBe(hash);
    expect(hashTokenSecret("s", V2.value)).not.toBe(hash);
    expect([verifyTokenSecret("s", V1.value, hash), verifyTokenSecret("t", V1.value, hash), verifyTokenSecret("s", V2.value, hash), verifyTokenSecret("s", V1.value, "xyz")]).toEqual([true, false, false, false]);
  });

  test("the compare is the constant-time one", () => {
    const compared = spyOn(crypto, "timingSafeEqual");
    verifyTokenSecret("s", V1.value, hashTokenSecret("s", V1.value));
    constantTimeEqual("a", "bb");
    expect(compared).toHaveBeenCalledTimes(2);
    compared.mockRestore();
  });

  test("a static row's line is hmac:v1 and the hash of the secret", () => {
    const made = newApiToken();
    expect(hashStaticToken(made.token, V1.value)).toBe(`hmac:v1:${hashTokenSecret(made.secret, V1.value)}`);
    expect(() => hashStaticToken("not a token", V1.value)).toThrow("not an API token");
  });
});

describe("the pepper", () => {
  test("the environment variable is read directly when no store is mounted, and the first version signs", async () => {
    const source = pepperSourceOf({ refs: [{ version: 2, ref: "secret:env:P2" }, { version: 1, ref: "secret:env:P1" }], env: { P1: "one", P2: "two" } });
    expect(await source()).toEqual([{ version: 2, value: "two" }, { version: 1, value: "one" }]);
  });

  test("a store is asked when one is mounted", async () => {
    const asked: string[] = [];
    const store = { tryResolve: async (ref: string) => (asked.push(ref), "from-store"), resolve: async () => "", schemes: () => [] };
    expect(await pepperSourceOf({ store: () => store as never, env: {} })()).toEqual([{ version: 1, value: "from-store" }]);
    expect(asked).toEqual(["secret:env:AGENT_HARNESS_TOKEN_PEPPER"]);
  });

  test.each([
    ["no variable", {}, undefined, "secret_not_found"],
    ["an empty variable", { AGENT_HARNESS_TOKEN_PEPPER: "" }, undefined, "secret_not_found"],
    ["a reference that is not env and no store", {}, "secret:db:pepper", "secret_store_unavailable"],
    ["a plain value", {}, "plain", "bad_secret_reference"],
  ])("%s is a typed error naming the reference", async (_name, env, ref, code) => {
    const failure = await pepperSourceOf({ refs: ref, env })().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(SecretError);
    expect((failure as SecretError).code).toBe(code as never);
    expect((failure as SecretError).message).toContain(ref ?? "AGENT_HARNESS_TOKEN_PEPPER");
  });
});

describe("the database authenticator", () => {
  const clock = new ManualClock(START);
  const build = (rows: ApiToken[], peppers: readonly IPepper[] = [V1]) => {
    const unit = memory(rows);
    return { unit, authenticator: new DatabaseAuthenticator({ withUnit: () => unit.withUnit, peppers: async () => peppers, clock }) };
  };

  test("a valid token is the caller, tenant and scopes it carries", async () => {
    const { made, row } = stored(V1, { callerName: "CI" });
    const { authenticator } = build([row]);
    expect(await authenticator.authenticate(bearer(made.token))).toEqual({
      ok: true,
      caller: { id: "ci", name: "CI", kind: "service" },
      tenant: "acme",
      scopes: ["sessions:read"],
      tokenId: row.id,
      by: "database",
    });
  });

  const other = newApiToken();
  test.each([
    ["a wrong secret", (made: { id: string }) => `agha_${made.id}_${"B".repeat(43)}`, AiErrorCode.AuthInvalid],
    ["an unknown id", () => other.token, AiErrorCode.AuthInvalid],
  ])("%s is refused auth_invalid without saying which part was wrong", async (_name, token, code) => {
    const { made, row } = stored(V1);
    const refused = await build([row]).authenticator.authenticate(bearer(token(made)));
    expect(refused).toEqual({ ok: false, code, message: "the token is not valid" });
  });

  test.each([
    ["expired", { expiresAt: new Date(START.getTime() - 1000) }, AiErrorCode.TokenExpired],
    ["revoked", { revokedAt: START }, AiErrorCode.TokenRevoked],
  ])("a %s token is refused with its code", async (_name, extra, code) => {
    const { made, row } = stored(V1, extra);
    expect(await build([row]).authenticator.authenticate(bearer(made.token))).toMatchObject({ ok: false, code });
  });

  test("a token with another prefix is not recognised", () => {
    expect(build([]).authenticator.recognises(bearer(`xgha_${newApiToken().token.slice(5)}`))).toBe(false);
  });

  test("a token made under version 1 verifies after version 2 is added and stops when version 1 is dropped", async () => {
    const { made, row } = stored(V1);
    const ok = async (peppers: readonly IPepper[]) => (await build([row], peppers).authenticator.authenticate(bearer(made.token))).ok;
    expect([await ok([V1]), await ok([V2, V1]), await ok([V2])]).toEqual([true, true, false]);
  });

  test("last use is written at most once a minute", async () => {
    const { made, row } = stored(V1);
    const { authenticator, unit } = build([row]);
    for (const wait of [0, 30, 20, 60]) {
      clock.advance(wait);
      await authenticator.authenticate(bearer(made.token));
    }
    expect(unit.touched).toHaveLength(2);
  });
});

describe("the static authenticator", () => {
  const clock = new ManualClock(START);
  const made = newApiToken();
  const row = (extra: Record<string, unknown> = {}) =>
    StaticRowSchema.parse({ id: made.id, hash: hashStaticToken(made.token, V1.value), caller: { id: "ci" }, tenant: "acme", scopes: ["*"], ...extra });
  const run = (token: string, extra: Record<string, unknown> = {}) =>
    new StaticAuthenticator({ rows: [row(extra)], peppers: async () => [V1], clock }).authenticate(bearer(token));

  test("a listed token is its caller", async () => {
    expect(await run(made.token)).toMatchObject({ ok: true, caller: { id: "ci", kind: "service" }, tenant: "acme", scopes: ["*"], by: "static" });
  });

  test.each([
    ["a wrong secret", `agha_${made.id}_${"B".repeat(43)}`, {}, AiErrorCode.AuthInvalid],
    ["a row past its expires_at", made.token, { expires_at: new Date(START.getTime() - 1000).toISOString() }, AiErrorCode.TokenExpired],
  ])("%s is refused", async (_name, token, extra, code) => {
    expect(await run(token, extra)).toMatchObject({ ok: false, code });
  });

  test.each([
    ["a plain token", made.token, "plain token"],
    ["a bare hash", "ab".repeat(32), "hmac:v1"],
    ["a short hash", "hmac:v1:abc", "hmac:v1"],
  ])("a row whose hash is %s is refused when it is parsed", (_name, hash, message) => {
    const parsed = StaticRowSchema.safeParse({ id: made.id, hash, caller: { id: "ci" }, tenant: "acme", scopes: ["*"] });
    expect(parsed.success).toBe(false);
    expect(JSON.stringify(parsed.error?.issues)).toContain(message);
  });
});

describe("the launch authenticator", () => {
  const token = "agha_launch_0123456789abcdefghij";
  const run = (given: string, env: NodeJS.ProcessEnv) => new LaunchAuthenticator({ tokenEnv: "LAUNCH", tenant: "desk" }, env).authenticate(bearer(given));

  test("the token of the variable is the launch user with every scope", async () => {
    expect(await run(token, { LAUNCH: token })).toEqual({ ok: true, caller: { id: "launch", name: null, kind: "user" }, tenant: "desk", scopes: ["*"], tokenId: null, by: "launch" });
  });

  test.each([
    ["a wrong token", "agha_launch_zzzzzzzzzzzzzzzzzzzz", { LAUNCH: token }],
    ["an empty variable", token, { LAUNCH: "" }],
    ["no variable", token, {}],
  ])("%s is refused", async (_name, given, env) => {
    expect(await run(given, env)).toMatchObject({ ok: false, code: AiErrorCode.AuthInvalid });
  });
});

describe("the chain", () => {
  const clock = new ManualClock(START);
  /** An authenticator that recognises what `takes` says and counts its calls. */
  const stub = (name: string, takes: (token: string) => boolean, calls: string[] = []): IAuthenticator => ({
    name,
    recognises: (credential) => takes(credential.token),
    authenticate: async (credential) => {
      calls.push(`${name}`);
      return credential.token.endsWith("good") || credential.token.endsWith("G")
        ? { ok: true, caller: { id: name, name: null, kind: "user" }, tenant: "t", scopes: [], tokenId: null, by: name }
        : { ok: false, code: AiErrorCode.AuthInvalid, message: "the token is not valid" };
    },
  });

  test("the first authenticator that recognises the token decides, in order", async () => {
    const calls: string[] = [];
    const chain = new Auth([stub("first", (t) => t.startsWith("a"), calls), stub("second", () => true, calls)], { clock });
    const [a, b] = [await chain.authenticate(bearer("a-good")), await chain.authenticate(bearer("b-good"))];
    expect([a, b].map((result) => (result.ok ? result.by : result.code))).toEqual(["first", "second"]);
    expect(chain.authenticators()).toEqual(["first", "second"]);
  });

  test("a token nobody recognises is auth_invalid, never anonymous and never a fall through", async () => {
    const calls: string[] = [];
    const chain = new Auth([stub("only", (t) => t.startsWith("a"), calls)], { clock });
    expect(await chain.authenticate(bearer("zzz"))).toMatchObject({ ok: false, code: AiErrorCode.AuthInvalid });
    expect(calls).toEqual([]);
  });

  test("ten failures from one source in five minutes lock it out without running an authenticator, until the window passes", async () => {
    const calls: string[] = [];
    const manual = new ManualClock(START);
    const chain = new Auth([stub("only", () => true, calls)], { clock: manual });
    for (let i = 0; i < 10; i += 1) {
      await chain.authenticate(bearer(`bad-${i}`, "10.0.0.1"));
    }
    expect(calls).toHaveLength(10);
    expect(await chain.authenticate(bearer("x-good", "10.0.0.1"))).toMatchObject({ ok: false, code: AiErrorCode.AuthInvalid });
    expect(calls).toHaveLength(10);
    expect((await chain.authenticate(bearer("x-good", "10.0.0.2"))).ok).toBe(true);
    manual.advance(301);
    expect((await chain.authenticate(bearer("x-good", "10.0.0.1"))).ok).toBe(true);
  });

  test("failures against one token id lock that id out whatever the source", async () => {
    const made = newApiToken();
    const calls: string[] = [];
    const chain = new Auth([stub("only", () => true, calls)], { clock, lockout: { failures: 3, windowSeconds: 60 } });
    for (let i = 0; i < 3; i += 1) {
      await chain.authenticate(bearer(`agha_${made.id}_${"B".repeat(43)}`, `10.0.0.${i}`));
    }
    await chain.authenticate(bearer(`agha_${made.id}_${"G".repeat(43)}`, "10.9.9.9"));
    expect(calls).toHaveLength(3);
  });
});

describe("the audit events", () => {
  test("every attempt and token change is an event, and no event holds the token or its secret", async () => {
    const { made, row } = stored(V1);
    const clock = new ManualClock(START);
    const unit = memory([row]);
    const events: AuthAuditEvent[] = [];
    const chain = new Auth([new DatabaseAuthenticator({ withUnit: () => unit.withUnit, peppers: async () => [V1], clock })], { clock, emit: () => (event) => events.push(event) });
    const wrong = `agha_${made.id}_${"B".repeat(43)}`;
    await chain.authenticate(bearer(made.token, "10.0.0.1"));
    await chain.authenticate(bearer(wrong, "10.0.0.1"));
    await chain.authenticate(bearer("garbage", "10.0.0.1"));
    expect(events.map((event) => [event.kind, "code" in event ? event.code : null, "tokenId" in event ? event.tokenId : null])).toEqual([
      [AuthAuditKind.Succeeded, null, made.id],
      [AuthAuditKind.Failed, AiErrorCode.AuthInvalid, made.id],
      [AuthAuditKind.Failed, AiErrorCode.AuthInvalid, null],
    ]);
    const dump = JSON.stringify(events);
    for (const secret of [made.token, made.secret, wrong, "garbage"]) {
      expect(dump).not.toContain(secret);
    }
  });
});
