/**
 * The default graph: generate -> approval -> ask -> run tools -> ..., until the answer is final.
 *
 * Each node's ways out are its transitions, in priority order, each with the label a trace and `graph.routed` show: read a
 * node's block, top to bottom, and the last transition is the one taken when none above it is. `generate` is where the loop
 * decides: tool calls go to approval, a final answer ends the turn (through `exit_guard` when the turn has hooks: the `stop`
 * gate may keep it going), and anything else is another pass. `index.ts` reads the
 * whole graph aloud.
 *
 * A node that fails or is canceled ends the turn by itself, and the kit's cancel route comes first for every node, so none
 * of them is listed. The budget is the engine's: before every model call it judges steps, tokens and time, so no node or
 * transition asks for it.
 */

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
