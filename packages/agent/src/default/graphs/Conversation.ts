
import type { AiTokenCounter } from "@agent-harness/core/Tokens";
import { AiGraph } from "../../engine/Graph";
import { END } from "../../engine/Route";
import { to } from "../../engine/Transition";
import { Afterwards, Alongside, EXIT_GUARD, FactExtraction, FirstTitle, GENERATE, Summarize, Title, TurnSummary } from "../nodes";
import type { Classify } from "../nodes";
import { isFinalAnswer } from "../Rules";
import { KEEP_RECENT_BATCHES, KEEP_RECENT_TURNS, OVER_RATIO, SUMMARIZE_OVER_TOKENS } from "../Defaults";
import { defaultGraph } from "./Default";

export type ConversationGraphOptions = {
  summarizeOver?: number | null;
  summarizeOverRatio?: number | null;
  counter?: AiTokenCounter | null;
  keepRecentTurns?: number;
  keepRecentBatches?: number | null;
  title?: boolean;
  titleGuidance?: string | null;
  facts?: boolean;
  turnSummary?: boolean;
  kinds?: Iterable<string> | null;
  triage?: Classify | null;
  settle?: "now" | "later";
};

export function conversationGraph(options: ConversationGraphOptions = {}): AiGraph {
  const summarizeOver = options.summarizeOver === undefined ? SUMMARIZE_OVER_TOKENS : options.summarizeOver;
  const keepRecentTurns = options.keepRecentTurns ?? KEEP_RECENT_TURNS;
  const keepRecentBatches = options.keepRecentBatches === undefined ? KEEP_RECENT_BATCHES : options.keepRecentBatches;
  const title = options.title ?? true;
  const facts = options.facts ?? true;
  const turnSummary = options.turnSummary ?? false;
  const settle = options.settle ?? "now";

  let graph = defaultGraph();

  const ratio = options.summarizeOverRatio === undefined ? OVER_RATIO : options.summarizeOverRatio;
  if (summarizeOver !== null || (options.summarizeOverRatio ?? null) !== null) {
    graph = graph.before(
      GENERATE,
      new Summarize({
        over: summarizeOver,
        overRatio: ratio,
        keepRecentTurns,
        keepRecentBatches,
        counter: options.counter ?? null,
      }),
    );
  }

  if (facts || turnSummary || (title && settle === "later")) {
    const nodes = [
      ...(facts ? [new FactExtraction({ kinds: options.kinds ?? null })] : []),
      ...(turnSummary ? [new TurnSummary()] : []),
    ];
    const afterwards = new Afterwards(nodes, { later: settle === "later" });
    graph = graph.replace(GENERATE, "final answer", to(afterwards, { when: isFinalAnswer(), label: "final answer" }), {
      nodes: [afterwards.transitions(to(END.completed))],
    });
    graph = graph.replace(EXIT_GUARD, "exit allowed", to(afterwards, { label: "exit allowed" }));
  }

  if (options.triage !== undefined && options.triage !== null) {
    graph = graph.prepend(options.triage);
  }

  if (title) {
    graph = graph
      .prepend(new Alongside([new Title({ once: true, guidance: options.titleGuidance ?? null })]))
      .prepend(new FirstTitle());
  }

  return graph.named("agent-kit.conversation");
}
