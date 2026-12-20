import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiAgent } from "@agent-harness/agent/Agent";
import { defaultGraph } from "@agent-harness/agent/default/graphs/index";
import { Title } from "@agent-harness/agent/default/nodes/Title";
import type { AiEventSink } from "@agent-harness/agent/events/Emitter";
import type { AiClient } from "@agent-harness/core/Client";
import { ENDPOINT_KINDS } from "@agent-harness/core/operations/Names";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { StaticAgentSource, builtAgent } from "@agent-harness/sessions/Agents";
import type { BuiltAgent } from "@agent-harness/sessions/Agents";
import { graphKind } from "@agent-harness/sessions/graphs/index";
import type { SessionConfig } from "@agent-harness/sessions/records/Settings";

import { collectPluginEvents } from "../support/PluginEvents";
import { BEDROCK_MODELS } from "../support/Settings";
import { GOLDEN_CALLER, goldenName } from "./Support";
import type { GoldenHost } from "./Support";


export type AgentMaterials = { readonly client: AiClient; readonly commit: AiEventSink; readonly config: SessionConfig };

export type AgentHostOptions = {
  readonly id: string;
  readonly agent: (materials: AgentMaterials) => AiAgent | BuiltAgent;
  readonly embedder?: boolean;
};

export async function openAgentHost(options: AgentHostOptions): Promise<GoldenHost> {
  const dir = mkdtempSync(join(tmpdir(), `${goldenName(options.id)}-`));
  const traces = join(dir, "traces");
  mkdirSync(traces, { recursive: true });
  let host: IHost | null = null;
  const source = new StaticAgentSource((_session, config, commit) => {
    if (host === null) {
      throw new Error("a turn started before the host was open");
    }
    return options.agent({ client: host.client, commit, config });
  });
  try {
    host = await createHost({
      plugins: [
        { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
        { id: "models", module: "@agent-harness/plugin-models/Catalogue" },
        { id: "bedrock", module: "@agent-harness/plugin-providers/Bedrock" },
        { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
        { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      ] as never,
      agent: { model: BEDROCK_MODELS.Haiku45 },
      agents: source,
      embedding: options.embedder === true ? { model: BEDROCK_MODELS.TitanV2 } : "none",
      trace: { directory: traces, flushSeconds: 0 },
      loops: { files: false, recovery: false, turns: false, ...(options.embedder === true ? {} : { embedding: false }) } as never,
    });
  } catch (error) {
    removeFolder(dir);
    throw error;
  }
  const opened = host;
  const plugin = collectPluginEvents(opened.kernel.root as never);
  return {
    host: opened,
    caller: GOLDEN_CALLER,
    dir,
    plugin,
    dispose: async () => {
      try {
        plugin.dispose();
        await opened.dispose();
      } finally {
        removeFolder(dir);
      }
    },
  };
}

function removeFolder(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
  }
}

const { Chat, Decision } = ENDPOINT_KINDS;

export function decisionChain(options: { readonly shadow?: boolean; readonly chat?: boolean } = {}): readonly Record<string, unknown>[] {
  const decision = { endpoint: Decision, model: BEDROCK_MODELS.Haiku55, request: { json_mode: "plain" }, min_confidence: 0.85, shadow: options.shadow === true };
  return options.chat === false ? [decision] : [decision, { endpoint: Chat }];
}

export async function openTitleNodeHost(id: string): Promise<GoldenHost> {
  return await openAgentHost({
    id,
    agent: ({ client, commit }) =>
      new AiAgent("worker", { model: BEDROCK_MODELS.Haiku45, client, instructions: "Reply with the single word ok.", graph: defaultGraph().prepend(new Title({ once: true })) }).withCommit(commit),
  });
}

export async function openRecallHost(id: string): Promise<GoldenHost> {
  return await openAgentHost({
    id,
    embedder: true,
    agent: ({ client, commit, config }) =>
      builtAgent(
        new AiAgent("worker", {
          model: BEDROCK_MODELS.Haiku45,
          client,
          instructions: "You are a short, direct assistant. Answer from what you are told about the person, in a few words.",
          graph: graphKind("chat")?.graphFor?.(config) ?? defaultGraph(),
        }).withCommit(commit),
        { definition: { memory_access: { recall: true } } },
      ),
  });
}
