import { afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiAgent } from "@agent-harness/agent";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { StaticAgentSource } from "@agent-harness/sessions/Agents";

import { ScriptedGenerator, answer, toolCall } from "../agent/EngineSupport";
import { runtimeWithRuns } from "../agent/harnessSupport";

// Done-when item 7 of docs/specs/EVENT_BUS_PLAN.md: two clients approving one approval give one success and one "already settled" (`not_awaiting`).

const ann = AiCallerSchema.parse({ id: "ann" });
const dirs: string[] = [];
const hosts: IHost[] = [];

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds is a temp file: left for it
    }
  }
});

test("item 7: two clients answering one approval differently give one success and one already settled", async () => {
  const { runtime } = runtimeWithRuns();
  const dir = mkdtempSync(join(tmpdir(), "proof-approvers-"));
  dirs.push(dir);
  const model = new ScriptedGenerator(toolCall("note", { input: { text: "hi" } }), answer("Saved."));
  const host = await createHost({
    plugins: [
      { id: "clock", module: "@agent-harness/plugin-clock/Manual", options: { start: "2031-05-06T07:08:09Z" } },
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["unused"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    agents: new StaticAgentSource((_session, _config, commit) => new AiAgent("agent", { model: "test:m", client: model, commit, tools: runtime, settings: { wait: { suspend: true } } })),
    polling: { cancelSeconds: 0.05, heartbeatSeconds: 0.05 },
    loops: { recovery: false },
  });
  hosts.push(host);
  const { session } = await host.createSession({ caller: ann });
  const turnId = (await host.startTurn({ caller: ann, sessionId: session.id, message: "note it" })).turn!.id;
  const stop = Date.now() + 20_000;
  while ((await host.getTurn({ caller: ann, sessionId: session.id, turnId })).turn.state !== "awaiting_input") {
    if (Date.now() > stop) {
      throw new Error("STALE: the turn suspends");
    }
    await new Promise((resolve) => setTimeout(resolve, 20));
  }
  const ask = { caller: ann, sessionId: session.id, turnId, askId: "approve:tu-1", approved: true };
  const settled = await Promise.allSettled([host.answerTurn(ask), host.answerTurn({ ...ask, approved: false })]);
  expect(settled.filter((one) => one.status === "fulfilled")).toHaveLength(1);
  const refused = settled.filter((one): one is PromiseRejectedResult => one.status === "rejected");
  expect(refused).toHaveLength(1);
  expect(["already_resolved", "not_awaiting"]).toContain((refused[0]!.reason as { code: string }).code);
}, 60_000);
