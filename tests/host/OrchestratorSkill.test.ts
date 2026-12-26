import { expect, test } from "bun:test";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { bundledOptions } from "@agent-harness/api/Modules";
import { AGENT_LIST, AGENT_START, AGENT_STOP, AiCallerSchema } from "@agent-harness/core";
import { createHost } from "@agent-harness/host";
import { quietChat } from "./QuietChat";

const DISPATCHER = "version: 1\nagent: dispatcher\ndescription: Delegates\ninstructions: Delegate.\ntools: { enabled: [agent_message, agent_session] }\ndelegates: [assistant]\n";
const LOAD = { tools: [{ name: "skills", input: { op: "load", skill_name: "agha-orchestrator" } }] };
const START = { tools: [{ name: AGENT_START, input: { agents: [{ agent: "assistant", task: "Look around." }] } }] };

type Request = { tools?: { function: { name: string } }[]; messages: unknown[] };

test.each([
  ["the default chat, after loading the skill", undefined, [LOAD, START]],
  ["an agent whose tool list names only the talk tools", "dispatcher", [START]],
])("%s starts a sub-agent, which can start none", async (_name, agent, steps) => {
  const dir = await mkdtemp(join(tmpdir(), "agha-orchestrator-skill-"));
  try {
    await writeFile(join(dir, "dispatcher.agent.yaml"), DISPATCHER);
    const host = await createHost({
      modules: bundledOptions().modules,
      plugins: [
        { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: "libsql::memory:" } },
        { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: [JSON.stringify({ tools: [], skills: [], reason: "None." }), ...steps, "Done"] } },
        { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
        { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
        { id: "skills-internal", module: "@agent-harness/plugin-skills/Internal" },
        { id: "agents-directory", module: "@agent-harness/plugin-agents/Directory", options: { shipped: true, user: dir } },
        { id: "delegate-talk", module: "@agent-harness/plugin-tools/DelegateTalk" },
      ],
      agent: { model: "fake:scripted" },
      embedding: "none",
      loops: { embedding: false, files: false, recovery: false, turns: false },
    });
    try {
      await quietChat(host);
      const caller = AiCallerSchema.parse({ id: "ann" });
      const { session } = await host.createSession({ caller, ...(agent === undefined ? {} : { agent }) });
      const { turn } = await host.generate({ caller, sessionId: session.id, message: "Delegate a look around." });
      const calls = await host.withEnv(({ uow }) => uow.toolCalls.ofTurn(turn.id));
      const resultOf = (name: string) => JSON.stringify(calls.find(({ call }) => call.name === name)?.call.result);
      if (agent === undefined) {
        expect(resultOf("skills")).toContain(`Tools of this skill (available): ${[AGENT_LIST, "agent_message", "agent_session", AGENT_START, AGENT_STOP].join(", ")}`);
      }
      expect(resultOf(AGENT_START)).toContain("Started job");

      const binding = (host.kernel.root.providers.get("fake") as unknown as { factory(): { requests: Request[] } }).factory();
      const childRequest = () => binding.requests.find((request) => JSON.stringify(request.messages).includes("Look around.") && !JSON.stringify(request.messages).includes("Delegate a look around."));
      const stop = Date.now() + 10_000;
      while (childRequest() === undefined && Date.now() < stop) await new Promise((resolve) => setTimeout(resolve, 20));
      const child = childRequest();
      expect(child).toBeDefined();
      expect((child?.tools ?? []).map((tool) => tool.function.name)).not.toContain(AGENT_START);
    } finally {
      await host.dispose();
    }
  } finally {
    await rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
}, 30_000);
