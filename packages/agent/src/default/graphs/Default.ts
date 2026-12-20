
import { hasToolCalls } from "../../engine/Conditions";
import { AiGraph } from "../../engine/Graph";
import { END } from "../../engine/Route";
import { to } from "../../engine/Transition";
import { APPROVAL, ASK, CLOSE, EXIT_GUARD, GENERATE, RUN_TOOLS, exitGuarded, exitKept } from "../nodes";
import { isFinalAnswer } from "../Rules";

export function defaultGraph(): AiGraph {
  return new AiGraph("agent-kit.default", {
    entry: GENERATE,
    closer: CLOSE,
    nodes: [
      GENERATE.transitions(
        to(APPROVAL, { when: hasToolCalls(), label: "tool calls" }),
        to(EXIT_GUARD, { when: isFinalAnswer().and(exitGuarded()), label: "guard the exit" }),
        to(END.completed, { when: isFinalAnswer(), label: "final answer" }),
        to(GENERATE, { label: "more to do" }),
      ),
      EXIT_GUARD.transitions(to(GENERATE, { when: exitKept(), label: "kept going" }), to(END.completed, { label: "exit allowed" })),
      APPROVAL.transitions(to(ASK)),
      ASK.transitions(to(RUN_TOOLS)),
      RUN_TOOLS.transitions(to(GENERATE, { label: "next pass" })),
    ],
  });
}
