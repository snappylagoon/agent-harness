/**
 * `default/`: the kit's own graphs, built from the engine (`agent/engine`).
 *
 *     DEFAULT_GRAPH                       // generate -> approval -> ask -> tools -> generate -> ... -> the final answer
 *     conversationGraph()                 // that loop, with summarize, title and fact extraction around it
 *     const custom = DEFAULT_GRAPH.extend({ nodes: [MY_NODE.transitions(to(...))] });
 *
 * The default graph's vocabulary is its own, in `Rules.ts`, and its routes are in `graphs/` (read aloud in
 * `graphs/index.ts`). Its nodes (`nodes/`) are reusable by any graph.
 */

import { conversationGraph } from "./graphs/Conversation";
import { defaultGraph } from "./graphs/Default";

export const DEFAULT_GRAPH = defaultGraph();

export { conversationGraph, defaultGraph };
export { modelNode } from "./nodes";
export { isFinalAnswer } from "./Rules";
