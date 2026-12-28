
import { AiGraph } from "../../engine/Graph";
import { END } from "../../engine/Route";
import { to } from "../../engine/Transition";
import { Afterwards, Alongside, EXIT_GUARD, FactExtraction, FirstTitle, GENERATE, Title } from "../nodes";
import type { Classify } from "../nodes";
import { isFinalAnswer } from "../Rules";
import { defaultGraph } from "./Default";

export type ConversationGraphOptions = {
  title?: boolean;
  titleOnce?: boolean;
  titleGuidance?: string | null;
  facts?: boolean;
  kinds?: Iterable<string> | null;
  triage?: Classify | null;
  settle?: "now" | "later";
};

export function conversationGraph(options: ConversationGraphOptions = {}): AiGraph {
  const title = options.title ?? true;
  const facts = options.facts ?? true;
  const settle = options.settle ?? "now";

  let graph = defaultGraph();

  if (facts || (title && settle === "later")) {
    const nodes = facts ? [new FactExtraction({ kinds: options.kinds ?? null })] : [];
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
      .prepend(new Alongside([new Title({ once: options.titleOnce ?? true, guidance: options.titleGuidance ?? null })]))
      .prepend(new FirstTitle());
  }

  return graph.named("agent-kit.conversation");
}
