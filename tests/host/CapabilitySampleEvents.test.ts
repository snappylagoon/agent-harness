import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { aiToolListEverything } from "@agent-harness/agent";
import { pluginEventSource } from "@agent-harness/event-bus";
import type { BusEvent } from "@agent-harness/event-bus";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { PluginCapability } from "@agent-harness/kernel";
import type { IPluginEventView } from "@agent-harness/kernel";

import { SampleEvent, SampleIds, SamplePlugin } from "../../packages/plugin-capability-sample/src/Names";
import { pluginTurnTools } from "../../packages/host/src/PluginTurnTools";

// Seam 3 of the capability sample: the plugin events (E1, E2, E6, E7, E9a of docs/specs/2026-12-18-plugin-sample-proof-plan.md).
// The sample is a path row (trust user), so the grant is an explicit operator allow entry in the plugins file.

const SAMPLE_MODULE = join(import.meta.dir, "../../packages/plugin-capability-sample/src/Sample.ts").replaceAll("\\", "/");
const ALLOW = [
  PluginCapability.HooksGate,
  PluginCapability.TurnTools,
  `${PluginCapability.Data}:${SampleIds.Collection}`,
  PluginCapability.EventsPublish,
  `${PluginCapability.EventsSubscribe}:${SampleEvent.Pattern}`,
];
const NOTE_TEXT = "a private note text";
const SESSION = "s-events";

let dir = "";
let host: IHost;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "sample-events-"));
  const slash = dir.replaceAll("\\", "/");
  const file = join(dir, "plugins.yaml");
  // JSON is YAML
  writeFileSync(
    file,
    JSON.stringify({
      plugins: [
        { id: "clock", module: "@agent-harness/plugin-clock/System" },
        { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${slash}/host.db` } },
        { id: "data", module: "@agent-harness/plugin-data/Data", options: {} },
        { id: SamplePlugin.Name, module: SAMPLE_MODULE },
      ],
      allow: { [SamplePlugin.Name]: ALLOW },
    }),
  );
  host = await createHost({ plugins: file, embedding: "none", loops: { embedding: false, files: false, recovery: false, turns: false } } as never);
}, 60_000);
afterEach(async () => {
  await host.dispose();
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // a libSQL file the OS still holds
  }
}, 60_000);

const eventsOf = async (type: string): Promise<BusEvent[]> => [...(await (await host.bus()).read([type], 0, 50)).events];
const callTool = async (input: Record<string, unknown>) => {
  const plugged = await pluginTurnTools(host.kernel, { id: SESSION }, { turnId: "turn-1" });
  try {
    return await plugged.runtime?.invoke({ callId: "c1", tool: SampleIds.Tool, input, enabled: aiToolListEverything() } as never);
  } finally {
    await plugged.runtime?.aclose?.();
  }
};
const service = () => (host.kernel.root as unknown as { pluginEvents: { subscribe(plugin: string, topics: string[], on: (e: IPluginEventView) => void): () => void } }).pluginEvents;

describe("capability sample: the plugin events", () => {
  test("E9a mounting the sample puts exactly one changed event on the bus", async () => {
    // the plugin sends it at mount, or at the first tool call when the service was not there yet: a call must not add a second one
    await callTool({ text: NOTE_TEXT });
    const changed = await eventsOf(SampleEvent.Changed);
    expect(changed).toHaveLength(1);
    expect(changed[0]?.data).toMatchObject({ reason: "mounted" });
  }, 60_000);

  test("E1 and E2 a tool call publishes one note_added event: source, tenant, ids and no text", async () => {
    const result = await callTool({ text: NOTE_TEXT });
    const id = (JSON.parse((result as { output: string }).output) as { id: string }).id;
    const added = await eventsOf(SampleEvent.NoteAdded);
    expect(added).toHaveLength(1);
    expect(added[0]?.source).toBe(pluginEventSource(SamplePlugin.Name));
    expect(typeof added[0]?.data["tenant"]).toBe("string");
    expect(added[0]?.data).toMatchObject({ note_id: id, session_id: SESSION });
    expect(Object.keys(added[0]?.data ?? {}).sort()).toEqual(["note_id", "session_id", "tenant"]);
    expect(JSON.stringify(added[0])).not.toContain(NOTE_TEXT);
  }, 60_000);

  test.each([
    ["no text", {}],
    ["empty text", { text: "  " }],
    ["text is not a string", { text: 3 }],
  ] as const)("E6 a call that stores nothing (%s) publishes no note_added", async (_name, input) => {
    const result = await callTool({ ...input });
    expect(JSON.parse((result as { output: string }).output)).toMatchObject({ ok: false });
    expect(await eventsOf(SampleEvent.NoteAdded)).toEqual([]);
  }, 60_000);

  test("E7 a subscriber to the sample pattern gets a frozen copy; changing it does not change the bus copy", async () => {
    const seen: IPluginEventView[] = [];
    const stop = service().subscribe(SamplePlugin.Name, [SampleEvent.Pattern], (event) => seen.push(event));
    try {
      await callTool({ text: NOTE_TEXT });
      const deadline = Date.now() + 10_000;
      while (!seen.some((event) => event.type === SampleEvent.NoteAdded) && Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 50));
      }
    } finally {
      stop();
    }
    const got = seen.find((event) => event.type === SampleEvent.NoteAdded);
    expect(got).toBeDefined();
    expect(Object.isFrozen(got)).toBe(true);
    expect(Object.isFrozen(got?.data)).toBe(true);
    expect(() => {
      (got?.data as Record<string, unknown>)["note_id"] = "changed";
    }).toThrow();
    expect((await eventsOf(SampleEvent.NoteAdded))[0]?.data["note_id"]).not.toBe("changed");
  }, 60_000);
});
