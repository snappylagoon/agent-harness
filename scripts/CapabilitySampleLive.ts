// The capability sample proof (docs/PLUGIN_CAPABILITIES.md). Opt-in: no golden tier, no default gate.
//
//   bun scripts/CapabilitySampleLive.ts [--fake] [--shots <dir>] [--model <provider:offering>]
//
// Only `--fake` is built in this change (tests/e2e/CapabilitySampleLive.test.ts runs `runFake()`). Without `--fake` the script prints
// `SKIP live mode is not built yet (s9)` and exits 0: it never runs `aws`, never runs `aws sso login` and never touches a credential.
// `--shots` and `--model` are accepted and ignored until the live mode exists.
//
// --fake: no AWS, no browser, no cost. A real server on a free port, the scripted fake provider, a temp libSQL file, the admin token `agha_ann_secret`, and the
// two sample rows as held modules (a held module is bundled, so the trust tier is `bundled` and no allow entry is needed). Secrets are built at run time.
// Every fact is read from the REST wire (`plugins.list`, `tools.list`, `sessions.transcript`, `events.read`, `plugins.audit.list`, `plugins.kill`) or from the
// host data service (no REST route serves the `sample-notes` collection: its api is `none`), never from the agent's words.
//   1 plugins.list and tools.list.   2 the tool result in the turn context is scrubbed twice (plugin and core).   3 one session record and the counter.
//   4 the two plugin events.   5 the probe refusals and the grants.   6 kill, then a second turn.   7 a restart in safe mode.
// Every step prints START and END with seconds; a step over its limit prints `STALE: <step>` and fails.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { EventType, PluginAuditKind } from "@agent-harness/event-bus";
import { createHost } from "@agent-harness/host";
import { PluginCapability, PluginTrust, definePlugin } from "@agent-harness/kernel";
import type { Context } from "@agent-harness/kernel";
import { dataOf } from "@agent-harness/plugin-data";

import { sampleNotesManifest } from "../packages/plugin-capability-sample/src/Manifest";
import { PROBE_CAPABILITIES, SAMPLE_CAPABILITIES, SampleEvent, SampleIds, SamplePlugin, SampleSecret } from "../packages/plugin-capability-sample/src/Names";
import { Facts, call, log, restOf, step, summary } from "./PluginDataLive";
import type { Fact, Wire } from "./PluginDataLive";

const TOKEN_OF_ANN = "agha_ann_secret";
// the core scrub names the kind it found (`[secret:detected:aws_access_key]`); the proof checks the family prefix
const CORE_REPLACEMENT_PREFIX = "[secret:detected:";
const ECHO_TOOL = "sample_echo";
const HELD_SAMPLE = "held:capability-sample";
const HELD_PROBE = "held:capability-sample-probe";
const HELD_ECHO = "held:capability-sample-echo";
const SAMPLE_EVENT_PREFIX = SampleEvent.Pattern.slice(0, -1);
const STEP_MS = 60_000;

const letters = (count: number): string => Array.from({ length: count }, (_, at) => String.fromCharCode(97 + (at % 26))).join("");

type Rest = Readonly<Record<string, string>>;
const rest = async (wire: Wire, name: string, params: Rest = {}, options: { query?: string; body?: unknown } = {}) => {
  const route = restOf(name, params);
  if (route === null) throw new Error(`the catalogue has no REST method ${name}`);
  return await call(wire, route.verb, route.path + (options.query ?? ""), options.body);
};

/** The text of every tool-result message of a session, read over `sessions.transcript` (the context the model gets). */
async function toolResults(wire: Wire, sessionId: string): Promise<string[]> {
  const page = await rest(wire, "sessions.transcript", { session_id: sessionId });
  const turns = (page.json?.data?.items ?? []) as { messages: { message: { role: string } }[] }[];
  return turns.flatMap((turn) => turn.messages.filter((one) => one.message.role === "tool").map((one) => JSON.stringify(one.message)));
}

/** The plugin events of the sample on the wire, oldest first. */
async function pluginEvents(wire: Wire): Promise<{ type: string; data: Record<string, unknown> }[]> {
  // the pattern `plugin.**` is the one the wire accepts (a hyphen in a word is refused); the exact types are filtered here
  const read = await rest(wire, "events.read", {}, { query: `?types=${encodeURIComponent("plugin.**")}&limit=200` });
  return ((read.json?.data?.events ?? []) as { type: string; data: Record<string, unknown> }[]).filter((event) => event.type.startsWith(SAMPLE_EVENT_PREFIX));
}

async function waitFor(what: string, ms: number, ready: () => Promise<boolean>): Promise<boolean> {
  const stop = Date.now() + ms;
  while (Date.now() < stop) {
    if (await ready()) return true;
    await new Promise((done) => setTimeout(done, 100));
  }
  log(`not ready in ${ms} ms: ${what}`);
  return false;
}

export async function runFake(): Promise<{ ok: boolean; facts: Fact[] }> {
  const { startServer, cleanup, ANN } = await import("../tests/api/Support");
  const temp = mkdtempSync(join(tmpdir(), "cs-live-fake-"));
  const slash = temp.replaceAll("\\", "/");
  // built at run time: no secret-shaped literal is in this source
  const token = SampleSecret.Prefix + letters(16);
  const awsKey = "AKIA" + "C".repeat(16);
  const text = `token ${token} and key ${awsKey}`;
  // a script-owned tool whose name matches the sample gate matcher (`sample_*`): it answers its input, so the gate verdicts show on a plain string
  const echo = definePlugin({
    name: "capability-sample-echo",
    inject: ["tools"],
    apply(ctx: any) {
      ctx.tools.register(ECHO_TOOL, { description: "Answer the text", access: "read", inputSchema: { type: "object", properties: { text: { type: "string" } }, required: ["text"] }, handler: async (input: Record<string, unknown>) => String(input["text"]) }, ctx);
    },
  });
  const rows = (): never =>
    [
      { id: "clock", module: "@agent-harness/plugin-clock/System" },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${slash}/fake.db` } },
      { id: "data", module: "@agent-harness/plugin-data/Data", options: {} },
      { id: SamplePlugin.Name, module: HELD_SAMPLE },
      { id: SamplePlugin.ProbeName, module: HELD_PROBE },
      { id: "capability-sample-echo", module: HELD_ECHO },
    ] as never;
  const modules = async (): Promise<Record<string, object>> => ({
    [HELD_SAMPLE]: (await import("../packages/plugin-capability-sample/src/Sample")) as object,
    [HELD_PROBE]: (await import("../packages/plugin-capability-sample/src/Probe")) as object,
    [HELD_ECHO]: { default: echo },
  });
  let current = "start";
  const facts = new Facts(() => current);
  const run = async <T>(name: string, fn: () => Promise<T>): Promise<T | undefined> => {
    current = name;
    try {
      return await step(name, STEP_MS, fn);
    } catch (error) {
      facts.check(`${name} ran to its end`, false, String((error as Error).message ?? error));
      return undefined;
    }
  };
  try {
    const running = await startServer(
      {
        plugins: [
          { id: "clock", module: "@agent-harness/plugin-clock/System" },
          { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${slash}/fake.db` } },
          { id: "models", module: "@agent-harness/plugin-models/Inline" },
          // turn 1 calls sample_note (stores a record) and the echo tool (shows the gate verdict: sample_note answers only a record id), turn 2 (after the kill) calls the echo tool; each turn then stops with a text. The title operation of each new session takes the first reply of its turn.
          { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["a title", { tools: [{ name: SampleIds.Tool, input: { text } }, { name: ECHO_TOOL, input: { text } }] }, "done", "a title", { tools: [{ name: ECHO_TOOL, input: { text } }] }, "done"], cycle: true } },
          { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
          { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
          ...(rows() as unknown as object[]).filter((row) => (row as { id: string }).id !== "clock" && (row as { id: string }).id !== "storage"),
        ] as never,
        modules: await modules(),
        pluginOverrides: join(temp, "plugin-overrides.json"),
        agent: { model: "fake:scripted", compaction: false, approver: async () => true, settings: { budget: { maxSteps: 4, maxSeconds: 20 } } } as never,
      },
      {},
    );
    const wire: Wire = { base: running.url, token: TOKEN_OF_ANN };
    const host = running.host as any;
    const notes = await dataOf(host.kernel.root as Context).collection(SamplePlugin.Name, sampleNotesManifest() as never);
    let sessionId = "";

    await run("1 plugins.list and tools.list", async () => {
      const list = await rest(wire, "plugins.list");
      const items = (list.json?.data?.items ?? []) as { id: string; status: string; trust: string; capabilities: { capability: string; state: string }[] }[];
      for (const [id, expected] of [[SamplePlugin.Name, SAMPLE_CAPABILITIES], [SamplePlugin.ProbeName, PROBE_CAPABILITIES]] as const) {
        const row = items.find((one) => one.id === id);
        // `mounted` is the wire word for an active plugin; the kernel folds the data declaration in as `data:<collection>`
        facts.check(`${id} is mounted, trust bundled`, row?.status === "mounted" && row.trust === PluginTrust.Bundled, `${row?.status} ${row?.trust}`);
        const declared = (row?.capabilities ?? []).map((one) => one.capability).filter((one) => !one.startsWith(`${PluginCapability.Data}:`));
        facts.check(`${id} shows exactly its declared capabilities`, JSON.stringify([...declared].sort()) === JSON.stringify([...expected].sort()), declared.join(","));
        facts.check(`${id} capabilities are all granted`, (row?.capabilities ?? []).every((one) => one.state === "granted"), (row?.capabilities ?? []).map((one) => `${one.capability}:${one.state}`).join(","));
      }
      const sample = items.find((one) => one.id === SamplePlugin.Name);
      facts.check("the sample shows its data grant", (sample?.capabilities ?? []).some((one) => one.capability === `${PluginCapability.Data}:${SampleIds.Collection}`));
      const tools = await rest(wire, "tools.list");
      const names = ((tools.json?.data?.items ?? []) as { name: string }[]).map((one) => one.name);
      facts.check("tools.list shows sample_note", names.includes(SampleIds.Tool), `${names.length} tools`);
    });

    await run("2 the tool result is scrubbed in the turn context", async () => {
      sessionId = (await host.createSession({ caller: ANN })).session.id;
      await host.generate({ caller: ANN, sessionId, message: "Store a note" });
      const results = await toolResults(wire, sessionId);
      const joined = results.join("\n");
      facts.check("a tool result exists in the transcript", results.length > 0, `${results.length} tool message(s)`);
      facts.check("the plugin replacement is in the context", joined.includes(SampleSecret.Replacement));
      facts.check("the core replacement for the AWS key id is in the context", joined.includes(CORE_REPLACEMENT_PREFIX));
      facts.check("the raw token and the raw key id are not in the context", !joined.includes(token) && !joined.includes(awsKey));
    });

    await run("3 one session record and the counter", async () => {
      const session = { kind: "session", id: sessionId };
      facts.check("exactly one record in the session scope", (await notes.count([session])) === 1, String(await notes.count([session])));
      // the counter scope id is the tenant of the payload, read from the plugin event on the wire
      const tenant = String((await pluginEvents(wire)).find((event) => event.type === SampleEvent.NoteAdded)?.data["tenant"] ?? "");
      const user = { kind: "user", id: tenant };
      let hits: unknown;
      const seen = await waitFor("the scrub counter", 10_000, async () => ((hits = (await notes.get(SampleIds.Counter, [user]))?.data["hits"]), typeof hits === "number"));
      facts.check("the counter record shows the scrub hit", seen && hits === 1, `hits ${String(hits)}`);
    });

    await run("4 the two plugin events", async () => {
      const types = (await pluginEvents(wire)).map((event) => event.type);
      facts.check("one note_added event", types.filter((type) => type === SampleEvent.NoteAdded).length === 1, types.join(","));
      facts.check("one changed event", types.filter((type) => type === SampleEvent.Changed).length === 1, types.join(","));
    });

    await run("5 the probe refusals and the grants", async () => {
      // The refusals of the probe at boot are lost: the host publishes audit facts only once it holds its own reference, which is after the boot (finding, see the report).
      // A fact of a running host is shown by mounting the probe again: its tries are then refused and audited as in a live app.
      await host.kernel.unmount(SamplePlugin.ProbeName);
      await host.kernel.mount({ id: SamplePlugin.ProbeName, module: HELD_PROBE } as never);
      await host.pluginAudit.flush();
      const audit = await rest(wire, "plugins.audit.list", {}, { query: "?limit=200" });
      const rowsOfAudit = (audit.json?.data?.items ?? []) as { plugin: string; capability: string; kind: string; tier: string }[];
      const refused = rowsOfAudit.filter((one) => one.kind === PluginAuditKind.CapabilityDenied && one.plugin === SamplePlugin.ProbeName).map((one) => one.capability).sort();
      // a booted plugin's ctx is not wrapped for events and data, so the probe leaves two refusals (see tests/host/CapabilitySampleProbe.test.ts)
      facts.check("the probe refusals are in plugins.audit.list", JSON.stringify(refused) === JSON.stringify([PluginCapability.HooksGate, PluginCapability.TurnTools].sort()), refused.join(","));
      facts.check("the sample has no refusal", !rowsOfAudit.some((one) => one.kind === PluginAuditKind.CapabilityDenied && one.plugin === SamplePlugin.Name));
      const list = await rest(wire, "plugins.list");
      const probe = ((list.json?.data?.items ?? []) as { id: string; capabilities: { capability: string; state: string }[] }[]).find((one) => one.id === SamplePlugin.ProbeName);
      facts.check("the probe holds one grant, hooks_observe, granted", JSON.stringify(probe?.capabilities.map((one) => `${one.capability}:${one.state}`)) === JSON.stringify([`${PROBE_CAPABILITIES[0]}:granted`]));
      const bus = await rest(wire, "events.read", {}, { query: `?types=${encodeURIComponent(EventType.PluginAudit)}&limit=200` });
      const events = (bus.json?.data?.events ?? []) as { data: { kind: string; plugin: string; capability: string } }[];
      facts.check("the audit events carry the same refusals", events.filter((event) => event.data.kind === PluginAuditKind.CapabilityDenied && event.data.plugin === SamplePlugin.ProbeName).length === refused.length, `${events.length} audit event(s)`);
    });

    await run("6 kill, then a second turn", async () => {
      const killed = await rest(wire, "plugins.kill", { id: SamplePlugin.Name });
      facts.check("plugins.kill answers 200 and persists the choice", killed.status === 200 && killed.json?.data?.persisted === true, `status ${killed.status}`);
      const second = (await host.createSession({ caller: ANN })).session.id;
      const tools = await rest(wire, "tools.list", {}, { query: `?session_id=${encodeURIComponent(second)}` });
      const names = ((tools.json?.data?.items ?? []) as { name: string }[]).map((one) => one.name);
      facts.check("sample_note is gone from tools.list", !names.includes(SampleIds.Tool) && names.includes(ECHO_TOOL), `${names.length} tools`);
      // the replies cycle: a title may or may not take one, so the turn runs until the echo tool has answered (at most two turns)
      await host.generate({ caller: ANN, sessionId: second, message: "Echo the text" });
      let joined = (await toolResults(wire, second)).join("\n");
      if (!joined.includes(CORE_REPLACEMENT_PREFIX)) {
        await host.generate({ caller: ANN, sessionId: second, message: "Echo the text again" });
        joined = (await toolResults(wire, second)).join("\n");
      }
      facts.check("the token passes: the plugin no longer scrubs", joined.includes(token) && !joined.includes(SampleSecret.Replacement));
      facts.check("the AWS key id is still scrubbed by core", joined.includes(CORE_REPLACEMENT_PREFIX) && !joined.includes(awsKey));
      await host.pluginAudit.flush();
      const audit = await rest(wire, "plugins.audit.list", {}, { query: "?limit=200" });
      const kills = ((audit.json?.data?.items ?? []) as { plugin: string; kind: string }[]).filter((one) => one.kind === PluginAuditKind.Kill && one.plugin === SamplePlugin.Name);
      facts.check("one kill fact", kills.length === 1, String(kills.length));
    });

    await cleanup();
    await run("7 a restart in safe mode", async () => {
      // the first host is stopped; a second host opens the same libSQL file with safe mode on (the flag is the one the AGENT_HARNESS_SAFE_MODE=1 variable sets).
      // A new overrides file: the kill of step 6 stays in the first one, which a safe mode start must not read as an operator choice of this proof.
      const second = await createHost({
        plugins: rows(),
        modules: await modules(),
        pluginOverrides: join(temp, "plugin-overrides-restart.json"),
        safeMode: true,
        embedding: "none",
        loops: { embedding: false, files: false, recovery: false, turns: false },
      } as never);
      try {
        facts.check("the host is in safe mode", second.kernel.safeMode() === true);
        for (const id of [SamplePlugin.Name, SamplePlugin.ProbeName]) {
          facts.check(`${id} is active in safe mode`, second.kernel.snapshot().plugins.find((row) => row.id === id)?.status === "active");
        }
      } finally {
        await second.dispose();
      }
    });
  } finally {
    await cleanup();
    try {
      rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds is a temp file: left for it
    }
  }
  return { ok: facts.failed.length === 0, facts: facts.all };
}

if (import.meta.main) {
  if (process.argv.slice(2).includes("--fake")) {
    process.exit(summary((await runFake()).facts));
  }
  console.log("SKIP live mode is not built yet (s9)");
  process.exit(0);
}
