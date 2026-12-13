import { afterAll, beforeAll, describe, expect, test } from "bun:test";

import { HEADER_GENERATION_ID, V1Path } from "@agent-harness/api/v1/Paths";
import { AI_PREFIX } from "@agent-harness/protocol";
import { ChatErrorType } from "@agent-harness/core/converters/Converter";
import type { IAuth, IAuthCredential, IAuthRefusal, IAuthResult, ITokenLimits } from "@agent-harness/sessions/auth/Authenticator";

import { ANN, call, cleanup, startServer } from "./Support";
import type { Running } from "./Support";

// What a token may do on the model API: the door (token, scope), the token's limits, and the envelope of every refusal.

const NOTHING = `${AI_PREFIX}/nothing`;
const NO_LIMITS: ITokenLimits = { requestsPerMinute: null, maxOutputTokens: null, allowedModels: null, dailyUsd: null };
const row = (scopes: readonly string[], limits: Partial<ITokenLimits> = {}) => ({ scopes, limits: { ...NO_LIMITS, ...limits } });

const TOKENS: Readonly<Record<string, ReturnType<typeof row>>> = {
  agha_star_secret: row(["*"]),
  agha_call_secret: row(["models:call"]),
  agha_read_secret: row(["sessions:read"]),
  agha_pinned_secret: row(["models:call"], { allowedModels: ["other:*"] }),
  agha_judge_secret: row(["ai:judgement"]),
  agha_gen_secret: row(["ai:generation"]),
  agha_aistar_secret: row(["ai:*"]),
  agha_retr_secret: row(["ai:retrieval"]),
  agha_short_secret: row(["models:call"], { maxOutputTokens: 10 }),
  agha_slow_secret: row(["models:call"], { requestsPerMinute: 1 }),
};

const auth: IAuth = {
  authenticators: () => ["test"],
  async authenticate(credential: IAuthCredential): Promise<IAuthResult | IAuthRefusal> {
    const found = TOKENS[credential.token];
    return found === undefined
      ? { ok: false, code: "auth_invalid", message: "unknown token" }
      : { ok: true, caller: ANN, tenant: "default", scopes: found.scopes, tokenId: credential.token.split("_")[1] ?? null, limits: found.limits, by: "test" };
  },
};

let running: Running;
beforeAll(async () => {
  running = await startServer({ auth }, { limits: { jsonBytes: 2048, uploadBytes: 4096 } });
});
afterAll(cleanup);

const chat = { model: "fake:scripted", messages: [{ role: "user", content: "hi" }] };

type Case = [label: string, token: string | null, path: string, verb: string, body: unknown, status: number, errorType: string | null];

const cases: Case[] = [
  ["no token", null, V1Path.ChatCompletions, "POST", chat, 401, ChatErrorType.Authentication],
  ["a token nobody issued", "agha_who_nope", V1Path.ChatCompletions, "POST", chat, 401, ChatErrorType.Authentication],
  ["a token without models:call", "agha_read_secret", V1Path.ChatCompletions, "POST", chat, 403, ChatErrorType.PermissionDenied],
  ["a token without models:call reading models", "agha_read_secret", V1Path.Models, "GET", undefined, 403, ChatErrorType.PermissionDenied],
  ["the models:call scope", "agha_call_secret", V1Path.ChatCompletions, "POST", chat, 200, null],
  ["the * scope", "agha_star_secret", V1Path.ChatCompletions, "POST", chat, 200, null],
  ["a model outside allowedModels", "agha_pinned_secret", V1Path.ChatCompletions, "POST", chat, 403, ChatErrorType.PermissionDenied],
  ["more output tokens than maxOutputTokens", "agha_short_secret", V1Path.ChatCompletions, "POST", { ...chat, max_tokens: 100 }, 400, ChatErrorType.MaxTokensExceeded],
  ["fewer output tokens than maxOutputTokens", "agha_short_secret", V1Path.ChatCompletions, "POST", { ...chat, max_tokens: 5 }, 200, null],
  ["a body that is not the spec's shape", "agha_call_secret", V1Path.ChatCompletions, "POST", {}, 400, ChatErrorType.InvalidRequest],
  ["a generation nobody made", "agha_call_secret", `${V1Path.Generation}?id=gen-nothing`, "GET", undefined, 404, ChatErrorType.NotFound],
  // the ai:<category> scopes: a row that passes the door answers 400 for the empty body, never 403
  ["ai:judgement reaches decisions", "agha_judge_secret", V1Path.Decisions, "POST", {}, 400, ChatErrorType.InvalidRequest],
  ["ai:judgement does not reach chat", "agha_judge_secret", V1Path.ChatCompletions, "POST", chat, 403, ChatErrorType.PermissionDenied],
  ["ai:generation reaches chat", "agha_gen_secret", V1Path.ChatCompletions, "POST", chat, 200, null],
  ["ai:generation does not reach decisions", "agha_gen_secret", V1Path.Systemone, "POST", {}, 403, ChatErrorType.PermissionDenied],
  ["ai:* reaches chat", "agha_aistar_secret", V1Path.ChatCompletions, "POST", chat, 200, null],
  ["ai:* reaches decisions", "agha_aistar_secret", V1Path.Decisions, "POST", {}, 400, ChatErrorType.InvalidRequest],
  ["ai:retrieval reaches embeddings", "agha_retr_secret", V1Path.Embeddings, "POST", {}, 400, ChatErrorType.InvalidRequest],
  ["ai:retrieval lists the models", "agha_retr_secret", V1Path.EmbeddingsModels, "GET", undefined, 200, null],
  ["a body over the limit", "agha_call_secret", V1Path.ChatCompletions, "POST", { ...chat, user: "x".repeat(4096) }, 413, ChatErrorType.PayloadTooLarge],
];

describe("the door and the limits", () => {
  test.each(cases)("%s", async (_label, token, path, verb, body, status, errorType) => {
    const { response, json } = await call(running, verb, path, { token, ...(body === undefined ? {} : { body }) });
    expect(response.status).toBe(status);
    expect(response.headers.get(HEADER_GENERATION_ID)).toMatch(/^gen-/);
    if (errorType !== null) {
      expect(json.error.code).toBe(status);
      expect(json.error.metadata.error_type).toBe(errorType);
    }
  });
});

describe("requests a minute", () => {
  test("the call over the rate is a 429 with Retry-After, and another token is not slowed", async () => {
    const first = await call(running, "POST", V1Path.ChatCompletions, { token: "agha_slow_secret", body: chat });
    expect(first.status).toBe(200);
    const second = await call(running, "POST", V1Path.ChatCompletions, { token: "agha_slow_secret", body: chat });
    expect(second.status).toBe(429);
    expect(second.json.error.metadata.error_type).toBe(ChatErrorType.RateLimitExceeded);
    expect(Number(second.response.headers.get("Retry-After"))).toBeGreaterThanOrEqual(1);
    expect((await call(running, "POST", V1Path.ChatCompletions, { token: "agha_call_secret", body: chat })).status).toBe(200);
  });
});

describe("a path that is no route", () => {
  test("is a 404 error envelope of the model API", async () => {
    const { status, json } = await call(running, "GET", NOTHING, { token: "agha_call_secret" });
    expect(status).toBe(404);
    expect(json.error.code).toBe(404);
  });
});
