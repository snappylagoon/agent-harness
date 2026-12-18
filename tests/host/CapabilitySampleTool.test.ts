import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { aiToolListEverything } from "@agent-harness/agent";
import { AiCallerSchema } from "@agent-harness/core";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { PluginCapability } from "@agent-harness/kernel";
import type { Context } from "@agent-harness/kernel";
import { dataOf } from "@agent-harness/plugin-data";

import { sampleNotesManifest } from "../../packages/plugin-capability-sample/src/Manifest";
import { SampleIds, SamplePlugin } from "../../packages/plugin-capability-sample/src/Names";
import { pluginTurnTools } from "../../packages/host/src/PluginTurnTools";

// Seam 2 of the capability sample: the per-turn tool `sample_note` (T9, T10, T11 of docs/specs/2026-12-18-plugin-sample-proof-plan.md).
// The sample is a path row (trust user), so the grant is an explicit operator allow entry in the plugins file.

const ann = AiCallerSchema.parse({ id: "ann" });
const root = AiCallerSchema.parse({ id: "root" });
const SAMPLE_MODULE = join(import.meta.dir, "../../packages/plugin-capability-sample/src/Sample.ts").replaceAll("\\", "/");
const ALLOW = [PluginCapability.HooksGate, PluginCapability.TurnTools, `${PluginCapability.Data}:${SampleIds.Collection}`];
const OTHER_TOOL = "file_read";

let dir = "";
let host: IHost;

beforeEach(async () => {
  dir = mkdtempSync(join(tmpdir(), "sample-tool-"));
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
});
afterEach(async () => {
  await host.dispose();
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // a libSQL file the OS still holds
  }
});

const rowsOf = async (sessionId?: string) => (await host.listTools({ caller: ann, ...(sessionId === undefined ? {} : { sessionId }) })).items.filter((item) => item.name === SampleIds.Tool);
const call = (input: Record<string, unknown>) => ({ callId: "c1", tool: SampleIds.Tool, input, enabled: aiToolListEverything() }) as never;
const notesOf = async () => await dataOf(host.kernel.root as Context).collection(SamplePlugin.Name, sampleNotesManifest() as never);

describe("capability sample: the per-turn tool", () => {
  test("T9 tools.list without a session shows the row once and enabled; a core tool of the same name wins", async () => {
    expect(await rowsOf()).toMatchObject([{ name: SampleIds.Tool, enabled: true, plugin: SamplePlugin.Name, access: "write", linkedSkill: null }]);
    host.kernel.root.tools.register(SampleIds.Tool, { description: "core", inputSchema: {}, handler: () => "x" } as never, host.kernel.root);
    expect(await rowsOf()).toMatchObject([{ description: "core", plugin: null }]);
  }, 60_000);

  test("T10 a session whose agent tools.enabled lacks the tool: listed off, not offered in the turn, a call is refused as unknown", async () => {
    await host.updateSessionTypeSettings({ caller: root, code: "chat", config: { agent: { tools: { enabled: [OTHER_TOOL] } } } as never });
    const sessionId = (await host.createSession({ caller: ann })).session.id;
    expect(await rowsOf(sessionId)).toMatchObject([{ name: SampleIds.Tool, enabled: false }]);
    const plugged = await pluginTurnTools(host.kernel, { id: sessionId }, { toolsEnabled: [OTHER_TOOL] });
    expect((await plugged.runtime?.tools(aiToolListEverything()))?.map((spec) => spec.tool.name)).toEqual([]);
    const refused = await plugged.runtime?.invoke(call({ text: "hi" }));
    expect(refused?.kind).toBe("failed");
    expect(JSON.stringify(refused)).toContain(AiErrorCode.UnknownTool);
    await plugged.runtime?.aclose?.();
  }, 60_000);

  test("T2 and T11 a call stores one session record and answers its id; after a revoke the next call is denied and stores nothing", async () => {
    const notes = await notesOf();
    const scope = { kind: "session", id: "s-tool" };
    const plugged = await pluginTurnTools(host.kernel, { id: scope.id }, { turnId: "turn-1" });
    const listed = await plugged.runtime?.tools(aiToolListEverything());
    expect(listed?.map((spec) => spec.tool.name)).toEqual([SampleIds.Tool]);
    const first = await plugged.runtime?.invoke(call({ text: "hello" }));
    expect(first?.kind).toBe("completed");
    const id = (JSON.parse((first as { output: string }).output) as { id: string }).id;
    expect((await notes.get(id, [scope]))?.data).toMatchObject({ text: "hello" });
    expect(await notes.count([scope])).toBe(1);

    await host.kernel.unmount(SamplePlugin.Name);
    const denied = await plugged.runtime?.invoke(call({ text: "again" }));
    expect(denied?.kind).toBe("failed");
    expect(JSON.stringify(denied)).toContain(AiErrorCode.CapabilityDenied);
    expect(await notes.count([scope])).toBe(1);
    await plugged.runtime?.aclose?.();
  }, 60_000);
});
