import { OPERATIONS } from "@agent-harness/core";
import { HistoryStrategy } from "../records/Settings";

const TITLE = OPERATIONS["title.generate"];
const EXTRACT = OPERATIONS["memory.extract"];
const RECALL = OPERATIONS["memory.recall"];
const RESOLVE = OPERATIONS["memory.resolve"];
const SUMMARY = OPERATIONS["summaries.session"];
const COMPACTION = OPERATIONS["compaction.context"];
const TURN = OPERATIONS["summaries.turn"];
const SELECT = OPERATIONS["catalogue.select"];
import { chatGraph } from "./Chat";
import { operationGraph } from "./Compaction";
import { registerGraphKind, sessionGraphKind } from "./Kinds";


export const CHAT = registerGraphKind(
  sessionGraphKind({
    name: "chat",
    description: "a conversation a person has: history that is summarised as it grows, a title, and memory",
    allows: [TITLE.id, EXTRACT.id, RECALL.id, RESOLVE.id, COMPACTION.id, SUMMARY.id, TURN.id, SELECT.id],
    projects: ["title", "summary", "memory"],
    graphFor: chatGraph,
  }),
);

export const EVALUATION = registerGraphKind(
  sessionGraphKind({
    name: "evaluation",
    description: "a conversation replayed for a judge: a window of history, and nothing kept",
    allows: [COMPACTION.id, SUMMARY.id],
    strategies: [HistoryStrategy.Window],
  }),
);

export const OPERATION = registerGraphKind(
  sessionGraphKind({
    name: "operation",
    description: "a platform run: its history is not trimmed, it has no title, and it keeps facts as its memory says",
    allows: [EXTRACT.id, RECALL.id, RESOLVE.id, COMPACTION.id, SUMMARY.id, TURN.id],
    strategies: [],
    projects: ["memory"],
    graphFor: operationGraph,
  }),
);

export { graphAspectsSet, graphKind, graphKinds, registerGraphKind, sessionGraphKind, sessionGraphKindProblems } from "./Kinds";
export type { SessionGraphKind, SessionGraphKindInit } from "./Kinds";
