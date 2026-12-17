import { describe, expect, test } from "bun:test";

import { createClient } from "@agent-harness/client-sdk/index";
import { HARNESS_PREFIX } from "@agent-harness/protocol";

import { envelope, stubFetch } from "./Stubs";

// `harnesses.status` through the generic client: the REST route, the query and the camelCase result.

const ROW = { harness_id: "codex", name: "Codex", state: "signed_out", version: "0.100.0", minimum_version: "0.100.0", recorded_version: "0.100.0", install_hint: "npm i -g @openai/codex", login_command: "codex login", docs_url: "https://example.test", can_start: false, can_sign_in: true, can_install: false, probe_id: 1, probed_at: "2026-12-17T10:00:00.000Z" };

describe("harnesses.status", () => {
  test.each([
    { name: "no params", params: undefined, query: "" },
    { name: "refresh", params: { refresh: true }, query: "refresh=true" },
    { name: "one harness", params: { harnessId: "codex" }, query: "harness_id=codex" },
  ] as const)("$name is GET /harnesses with the query $query", async ({ params, query }) => {
    const stub = stubFetch(() => envelope({ harnesses: [ROW] }));
    const sdk = createClient({ baseUrl: "http://host.test/", token: "tok", fetch: stub.fetch });
    const result = await sdk.harnesses.status(params as never);
    expect(stub.seen[0]!.method).toBe("GET");
    expect(stub.seen[0]!.url.pathname).toBe(`${HARNESS_PREFIX}/harnesses`);
    expect(stub.seen[0]!.url.searchParams.toString()).toBe(query);
    expect(result.harnesses[0]).toMatchObject({ harnessId: "codex", canSignIn: true, loginCommand: "codex login", probedAt: "2026-12-17T10:00:00.000Z" });
  });
});

describe("harnesses.sign_in", () => {
  test("is POST /harnesses/{harness_id}/sign_in and answers the terminal in camelCase", async () => {
    const stub = stubFetch(() => envelope({ harness_id: "codex", terminal_id: "term_1", command: "codex login" }));
    const sdk = createClient({ baseUrl: "http://host.test/", token: "tok", fetch: stub.fetch });
    const result = await sdk.harnesses.signIn({ harnessId: "codex" });
    expect(stub.seen[0]!.method).toBe("POST");
    expect(stub.seen[0]!.url.pathname).toBe(`${HARNESS_PREFIX}/harnesses/codex/sign_in`);
    expect(result).toMatchObject({ harnessId: "codex", terminalId: "term_1", command: "codex login" });
  });
});

describe("harnesses.models", () => {
  test("is GET /harnesses/models and the result is camelCase", async () => {
    const row = { harness_id: "claude_code", state: "ready", source: "descriptor", probe_id: 1, models: [{ id: "sonnet", name: "Sonnet", is_default: true }] };
    const stub = stubFetch(() => envelope({ harnesses: [row] }));
    const sdk = createClient({ baseUrl: "http://host.test/", token: "tok", fetch: stub.fetch });
    const result = await sdk.harnesses.models({ harnessId: "claude_code" } as never);
    expect(stub.seen[0]!.url.pathname).toBe(`${HARNESS_PREFIX}/harnesses/models`);
    expect(stub.seen[0]!.url.searchParams.toString()).toBe("harness_id=claude_code");
    expect(result.harnesses[0]).toMatchObject({ harnessId: "claude_code", probeId: 1, models: [{ id: "sonnet", isDefault: true }] });
  });
});
