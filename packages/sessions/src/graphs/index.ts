import { OPERATIONS } from "@agent-harness/core";
import { HistoryStrategy } from "../records/Settings";

const TITLE = OPERATIONS["title.generate"];
const EXTRACT = OPERATIONS["memory.extract"];
const RECALL = OPERATIONS["memory.recall"];
const RESOLVE = OPERATIONS["memory.resolve"];
const SUMMARY = OPERATIONS["summaries.session"];
const TURN = OPERATIONS["summaries.turn"];
const SELECT = OPERATIONS["catalogue.select"];
import { chatGraph } from "./Chat";
import { compactedGraph, operationGraph } from "./Compaction";
import { registerGraphKind, sessionGraphKind } from "./Kinds";

/**
 * The session graph kinds: what a session type's sessions are, and what each reads of their settings.
 *
 *     const kind = graphKind("chat");
 *     sessionGraphKindProblems(kind, config);   // what the operations settings set that the kind does not allow
 *
 * `chat` is a conversation a person has: history, a title and memory. `evaluation` replays a conversation for a judge, so
 * its history is a window and nothing else is kept. `operation` is an agent run, like the runs the platform makes today:
 * it reads no history strategy, so a follow-up is handed every earlier turn, untrimmed, and it keeps facts as its `memory`
 * settings say. Every kind reads `summaries.session` (the cut inside a long turn).
 */

export const CHAT = registerGraphKind(
  sessionGraphKind({
    name: "chat",
    description: "a conversation a person has: history that is summarised as it grows, a title, and memory",
    allows: [TITLE.id, EXTRACT.id, RECALL.id, RESOLVE.id, SUMMARY.id, TURN.id, SELECT.id],
    projects: ["title", "summary", "memory", "turnSummary"],
    graphFor: chatGraph,
  }),
);

export const EVALUATION = registerGraphKind(
  sessionGraphKind({
    name: "evaluation",
    description: "a conversation replayed for a judge: a window of history, and nothing kept",
    allows: [SUMMARY.id],
    strategies: [HistoryStrategy.Window],
    graphFor: compactedGraph,
  }),
);

export const OPERATION = registerGraphKind(
  sessionGraphKind({
    name: "operation",
    description: "a platform run: its history is not trimmed, it has no title, and it keeps facts as its memory says",
    allows: [EXTRACT.id, RECALL.id, RESOLVE.id, SUMMARY.id, TURN.id],
    strategies: [],
    projects: ["memory", "turnSummary"],
    graphFor: operationGraph,
  }),
);

export { graphAspectsSet, graphKind, graphKinds, registerGraphKind, sessionGraphKind, sessionGraphKindProblems } from "./Kinds";
export type { SessionGraphKind, SessionGraphKindInit } from "./Kinds";
