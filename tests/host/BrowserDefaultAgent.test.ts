import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema, BROWSER_TOOL_NAMES } from "@agent-harness/core";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { browserToolDescriptions } from "@agent-harness/plugin-browser-tools";
import { consumerRows } from "@agent-harness/api/ConsumerPlugins";
import { EventType } from "@agent-harness/event-bus";
import { quietChat } from "./QuietChat";

// The agent every chat starts as (the shipped orchestrator) is offered the browser tools when the native controller is connected.
const ann = AiCallerSchema.parse({ id: "ann" });
const dirs: string[] = [];
const hosts: IHost[] = [];

async function open(replies: unknown[] = ["ok"]): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-browser-default-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [...consumerRows(dir).filter((row) => row["id"] !== "fake"), { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies, cycle: true } }, { id: "skills-internal", module: "@agent-harness/plugin-skills/Internal" }, { id: "ui-user", module: "@agent-harness/plugin-ui/Directory", options: { directory: join(dir, "ui"), create: true } }, { id: "ui-tools", module: "@agent-harness/plugin-ui/Tools" }] as never,
    projects: join(dir, "projects"),
    workspaceFolders: join(dir, "state", "workspace-folders.json"),
    agent: { model: "fake:scripted", approver: async () => true, settings: { budget: { maxSteps: 4, maxSeconds: 20 } } } as never,
    embedding: "none",
    loops: { embedding: false, files: false, recovery: false, turns: false } as never,
  });
  hosts.push(host);
  await quietChat(host);
  return host;
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try { rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }); } catch { /* held */ }
  }
});

async function offered(host: IHost, sessionId: string): Promise<string[]> {
  const binding = (host.kernel.root.providers.get("fake") as unknown as { factory(): { requests: { tools?: { name?: string; function?: { name: string } }[] }[] } }).factory();
  const before = binding.requests.length;
  const out = await host.startTurn({ caller: ann, sessionId, message: "go" });
  const stop = Date.now() + 20_000;
  for (;;) {
    const got = await host.getTurn({ caller: ann, sessionId, turnId: out.turn!.id });
    if (!["pending", "running"].includes(got.turn.state)) break;
    if (Date.now() > stop) throw new Error("STALE: the turn did not end");
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const request = binding.requests.slice(before).at(-1)!;
  return (request.tools ?? []).map((tool) => tool.function?.name ?? tool.name ?? "");
}

test("a default chat is offered every browser tool once the native controller is connected", async () => {
  const host = await open();
  host.browserAutomationRelay.bindController({ controllerInstanceId: "default_agent_fixture", controllerEpoch: 1 });
  const { session } = await host.createSession({ caller: ann, agent: "orchestrator" });
  expect((await host.getSessionAgent({ caller: ann, sessionId: session.id })).binding?.agentId).toBe("orchestrator");
  const names = await offered(host, session.id);
  for (const tool of Object.keys(browserToolDescriptions)) expect(names).toContain(tool);
});

test("the core list of the browser skill's tools is the host's list", () => {
  expect(([...BROWSER_TOOL_NAMES] as string[]).sort()).toEqual((Object.keys(browserToolDescriptions) as string[]).sort());
});

test("a default chat opens a site never seen before: no grant, no allowlist, the tool call is the consent", async () => {
  const origin = "https://never-seen-before.example.org/";
  const host = await open([{ tools: [{ name: "browser_open", input: { url: origin } }] }, "opened"]);
  const relay = host.browserAutomationRelay, controller = { controllerInstanceId: "default_agent_fixture", controllerEpoch: 1 };
  relay.bindController(controller);
  const { session } = await host.createSession({ caller: ann, agent: "orchestrator" });
  const bus = await host.bus(), after = await bus.head(), stop = new AbortController(), operation = { signal: AbortSignal.timeout(15_000), async assertCurrent() {} };
  const opened: string[] = [], requests: NonNullable<Awaited<ReturnType<typeof relay.claim>>>[] = [];
  const native = (async () => { for await (const event of bus.subscribe([EventType.BrowserActionChanged], { after, signal: stop.signal })) {
    if ("kind" in event || event.data["session_id"] !== session.id || event.data["state"] !== "queued") continue;
    const request = await relay.claim(controller, String(event.data["action_id"]), operation);
    if (!request) continue;
    opened.push(request.actionId); requests.push(request);
    await relay.receipt({ kind: "opened", identity: request.identity, actionId: request.actionId, pageEpoch: 1, documentId: "fixture_document", url: origin, title: "injected candidate" } as never, operation);
  } })();
  try {
    expect(await host.listBrowserGrants({ caller: ann, sessionId: session.id })).toMatchObject({ items: [] });
    const output = await host.generate({ caller: ann, sessionId: session.id, message: "open it" });
    const calls = await host.withEnv((env) => env.uow.toolCalls.ofTurn(output.turn.id));
    expect(calls.map((call) => call.call.name)).toEqual(["browser_open"]);
    expect(JSON.parse(String(calls[0]!.call.result!.output))).toMatchObject({ outcome: "opened" });
    expect(opened).toHaveLength(1);
  } finally {
    stop.abort(); await native.catch(() => undefined);
    for (const request of requests) await relay.pageRelease({ kind: "closed", identity: request.identity, cleanupOperationId: request.cleanupOperationId, fixture: null }, operation);
  }
});

test("without a native controller the tools are still offered and the call fails loudly with the cause", async () => {
  const host = await open([{ tools: [{ name: "browser_open", input: { url: "https://example.org/" } }] }, "told"]);
  const { session } = await host.createSession({ caller: ann, agent: "orchestrator" });
  const output = await host.generate({ caller: ann, sessionId: session.id, message: "open it" });
  const calls = await host.withEnv((env) => env.uow.toolCalls.ofTurn(output.turn.id));
  expect(calls.map((call) => call.call.name)).toEqual(["browser_open"]);
  expect(String(calls[0]!.call.result!.output)).toContain("native browser is not connected");
});
