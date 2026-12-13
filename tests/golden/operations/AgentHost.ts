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

/**
 * A golden host whose agent the test builds itself (`createHost({ agents })`): the same real host as `openGoldenHost` (own temp folder, own
 * libSQL file, the Bedrock provider, the shipped catalogue, a trace store), but each turn runs the agent the test makes, with the host's
 * REAL client. Needed where the side call is a node of the agent's graph (`decisions.decide`, `decisions.classify`) or where a tool call
 * is scripted (the permission check): the registry agent has neither. `Support.ts` is left as it is.
 */

/** What the test's agent is built from: the host's real model client and the sink that commits the turn. */
export type AgentMaterials = { readonly client: AiClient; readonly commit: AiEventSink; readonly config: SessionConfig };

export type AgentHostOptions = {
  /** The golden test id (`G04a`): it names the temp folder. */
  readonly id: string;
  /** The agent of one turn; the test may read its own state here (what the next turn asks). */
  readonly agent: (materials: AgentMaterials) => AiAgent | BuiltAgent;
  /** Mount Titan v2 as the embedder (memory tests); off by default. */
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
    // a file the OS still holds is a temp file: left for it
  }
}

const { Chat, Decision } = ENDPOINT_KINDS;

/** The model chain of a decision aspect as the gate runs it: the decision model on plain JSON at 0.85, then the chat model. */
export function decisionChain(options: { readonly shadow?: boolean; readonly chat?: boolean } = {}): readonly Record<string, unknown>[] {
  const decision = { endpoint: Decision, model: BEDROCK_MODELS.Haiku55, request: { json_mode: "plain" }, min_confidence: 0.85, shadow: options.shadow === true };
  return options.chat === false ? [decision] : [decision, { endpoint: Chat }];
}

/**
 * A host whose agent runs the `Title` node as a graph node of its own. The session graph adds the title nodes only while the aspect is on
 * (`chatGraph`), so a run that is `skipped` for `disabled` exists only where a node runs over a disabled aspect: this agent is that case.
 */
export async function openTitleNodeHost(id: string): Promise<GoldenHost> {
  return await openAgentHost({
    id,
    agent: ({ client, commit }) =>
      new AiAgent("worker", { model: BEDROCK_MODELS.Haiku45, client, instructions: "Reply with the single word ok.", graph: defaultGraph().prepend(new Title({ once: true })) }).withCommit(commit),
  });
}

/**
 * A host with the Titan embedder whose agent is the chat agent of the session type (its graph, built from the type's settings) and may
 * recall the tenant's facts (`memory_access.recall`): without that, recall reads only the session's own facts, so a second session never
 * gets the first one's fact. The registry agent has no such access, so cross-session recall needs this agent.
 */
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
