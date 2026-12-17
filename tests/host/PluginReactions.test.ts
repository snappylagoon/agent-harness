import { afterAll, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { PluginReactionAccess, PluginReactionActionKind } from "@agent-harness/core";
import { createHost, wakeMetadata } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import type { Context } from "@agent-harness/kernel";
import { dataOf } from "@agent-harness/plugin-data";
import { trustedWakeOf, withTrustedWake } from "../../packages/sessions/src/services/TrustedWake";
import { SessionAgentSource } from "../../packages/sessions/src/Runtime";
import { verify } from "@agent-harness/webhooks";

// The reaction host methods over the dispatcher: a webhook reaction posts one signed change event per record write; a wake binding maps to autonomous permissions.

const KEY = "ab".repeat(32);
const dir = mkdtempSync(join(tmpdir(), "host-reactions-"));
let host: IHost | undefined;
afterAll(async () => {
  await host?.dispose();
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // a file the OS still holds
  }
});

const manifest = { name: "note", scopes: ["user"], schema_version: 1, schema: { type: "object", properties: { title: { type: "string" } } }, fields: { title: { type: "text" } } };

test("a webhook reaction posts each matching change once, signed, with the event id as the idempotency key", async () => {
  const posts: { url: string; headers: Headers; body: string }[] = [];
  host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/System" },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/r.db` } },
      { id: "data", module: "@agent-harness/plugin-data/Data", options: {} },
    ] as never,
    secrets: {},
    secretMasterKey: async () => KEY,
    webhooks: {
      resolver: async () => ["93.184.216.34"],
      fetch: async (url: string | URL | Request, init?: RequestInit) => {
        posts.push({ url: String(url), headers: new Headers(init?.headers), body: String(init?.body) });
        return new Response("ok");
      },
    },
    loops: { files: false, recovery: false },
  } as never);
  const notes = await dataOf(host.kernel.root as unknown as Context).collection("notes", manifest);

  const made = await host.createPluginReaction({ plugin: "notes", collection: "note", ops: ["create"], action: { kind: PluginReactionActionKind.Webhook, url: "https://hooks.example.test/in" } });
  expect(made.secret).toStartWith("whsec_");
  expect(made.reaction.action).toMatchObject({ kind: "webhook", secret_ref: expect.stringMatching(/^secret:db:/) });
  expect(JSON.stringify(made.reaction)).not.toContain(made.secret!);

  await notes.create({ title: "one" }, { scope: { kind: "user", id: "u1" }, id: "a" });
  await host.sweepPluginReactions();
  await host.sweepPluginReactions();

  expect(posts).toHaveLength(1);
  const got = posts[0]!;
  const event = JSON.parse(got.body) as { id: string; op: string; record_id: string };
  expect(event).toMatchObject({ op: "create", record_id: "a" });
  expect(got.headers.get("idempotency-key")).toBe(event.id);
  expect(got.headers.get("webhook-id")).toBe(event.id);
  expect(await verify({ secret: made.secret!, id: event.id, timestamp: got.headers.get("webhook-timestamp")!, signature: got.headers.get("webhook-signature")!, body: got.body })).toBe(true);
  const { deliveries } = await host.listPluginReactionDeliveries({ id: made.reaction.id });
  expect(deliveries.map((d) => [d.event_id, d.state, d.attempts])).toEqual([[event.id, "delivered", 1]]);

  await host.deletePluginReaction({ id: made.reaction.id });
  expect((await host.listPluginReactions()).reactions).toEqual([]);
}, 60_000);

test("a wake binding becomes autonomous permissions with exactly its tools and access, and only the host can set them", () => {
  const cases = [
    { tools: [], access: PluginReactionAccess.Read },
    { tools: ["read_file", "note_add"], access: PluginReactionAccess.Write },
  ] as const;
  for (const { tools, access } of cases) {
    const metadata = wakeMetadata({ kind: PluginReactionActionKind.AgentWake, session_id: "s", template: "t", tools, access });
    expect(trustedWakeOf(metadata)).toEqual({ tools, access });
    const config = withTrustedWake({ agent: { permissions: { mode: "manual", ask: ["x"] } } } as never, metadata);
    expect(config.agent).toMatchObject({ permissions: { mode: "autonomous", allow: [...tools], ask: ["x"] }, tools: { enabled: [...tools] }, approvals: { autoApprove: access } });
  }
  expect(withTrustedWake({} as never, {})).toEqual({});
});

test("agentFor gives a default agent the wake access as its approvals default, and none without a wake", async () => {
  const cases = [
    { wake: undefined, expected: null },
    { wake: { tools: [], access: PluginReactionAccess.Read }, expected: "read" },
    { wake: { tools: ["note_add"], access: PluginReactionAccess.Write }, expected: "write" },
  ] as const;
  for (const { wake, expected } of cases) {
    let settings: { approvals?: { autoApprove?: string | null } } | undefined;
    const source = new SessionAgentSource(
      (async () => ({ identity: "a", client: {}, agent: {}, harness: null, harnessOptions: {}, revision: null, definition: {} })) as never,
      null,
      { make: ((_identity: unknown, options: { settings?: typeof settings }) => ((settings = options.settings), {})) as never },
    );
    await source.agentFor({} as never, {} as never, { runtime: null, commit: (async () => undefined) as never, ...(wake === undefined ? {} : { wake }) });
    expect(settings?.approvals?.autoApprove ?? null).toBe(expected);
  }
});
