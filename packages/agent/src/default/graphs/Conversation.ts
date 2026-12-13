/**
 * The conversation graph: the default loop, with what is done around a conversation's turns.
 *
 *     first_title -> alongside -+- summarize? -> generate -> approval -> ask -> run tools -> (summarize?) -> generate -> ... -> the final answer
 *                               |                                                                                           |
 *                               +- title (once), from the request, while the loop runs ------- joined ------ afterwards: fact extraction -> end
 *
 * It is `defaultGraph()`'s loop node for node (generate, approval, ask, run tools), and around it the operation nodes:
 *
 * - **first_title**, entered first, titles the conversation at once with the first sentence of what the person said (no
 *   model call); **title** replaces it with a model's, and if that fails the first sentence stays;
 * - **alongside** starts **title** (once: it does nothing when the record already holds a model's title) as the turn starts,
 *   and the loop goes on while it runs: it reads only the person's message (never the answer), with the session type's
 *   `titleGuidance` and the agent's system prompt as background, so the conversation is named while it is answered, not
 *   after. Its run is reported as `operation.completed` the moment it is made (a host names its session from it); its record is
 *   appended when the graph joins it, before the turn ends, whatever the ending, or suspends (`AiGraph.joined`);
 * - **summarize**, entered before every model call, does nothing until the conversation is over `summarizeOver` tokens or `summarizeOverRatio` of the model's window (a
 *   rough count), then puts a summary in place of the earlier turns in what the model is sent (the transcript stays whole);
 * - **afterwards** runs **fact extraction** (what this turn made worth keeping) once the answer is final: it reads the
 *   answer, so it cannot start sooner;
 * - **triage**, when given a `Classify` node, runs first, and a graph built from this one can branch on its label.
 *
 * An operation that fails never changes the answer: its run is reported as `operation.failed` (`operation.skipped` when it made no call) and the turn goes on. The answer
 * is final and on the record before fact extraction runs, and a cancel stops every side call. What the graph stores:
 * nothing. The title, the facts and the summary are records on the context and events, for whoever keeps them (the sessions
 * layer, or a platform's runner).
 *
 * `defaultGraph()` is untouched: an agent runs it unless it is given this one (`new AiAgent({ graph: conversationGraph() })`).
 */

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
  /**
   * A token count past which the earlier turns are summarised, keeping the last `keepRecentTurns` (`null`: never). The
   * count is the provider's, and a rough one for what it has not counted (`counter`). A fixed number: the model's window
   * is not read; `summarizeOverRatio` does that.
   */
  summarizeOver?: number | null;
  /**
   * Also summarise past this share of the called model's context window (its card), less the call's output reserve:
   * the threshold is the lower of it and `summarizeOver`, so a small window is never overflowed by a fixed number
   * (default `OVER_RATIO`, 0.7; `null`: the fixed number alone).
   */
  summarizeOverRatio?: number | null;
  /** A real tokenizer for what the provider has not counted (default: the rough counter of core `Tokens`). */
  counter?: AiTokenCounter | null;
  keepRecentTurns?: number;
  /**
   * A single turn that is still too long has the middle of its tool loop summarised, keeping the last
   * `keepRecentBatches` batches of calls (`null`: never cut inside a turn).
   */
  keepRecentBatches?: number | null;
  /** Switch the title node on. */
  title?: boolean;
  /** What kind of conversation this is, for the title to fit (a session type's). */
  titleGuidance?: string | null;
  /** Switch fact extraction on. */
  facts?: boolean;
  /** Switch the turn summary on: one short text per turn, once the answer is final. */
  turnSummary?: boolean;
  /** The kinds of fact to list (the operation's defaults when none). */
  kinds?: Iterable<string> | null;
  /** A `Classify` node run first. */
  triage?: Classify | null;
  /**
   * `later` does not wait for the title and the facts: the run ends at the answer, and `await run.settled()` gives the
   * response with their records.
   */
  settle?: "now" | "later";
};

/** The loop with the operation nodes around it. */
export function conversationGraph(options: ConversationGraphOptions = {}): AiGraph {
  const summarizeOver = options.summarizeOver === undefined ? SUMMARIZE_OVER_TOKENS : options.summarizeOver;
  const keepRecentTurns = options.keepRecentTurns ?? KEEP_RECENT_TURNS;
  const keepRecentBatches = options.keepRecentBatches === undefined ? KEEP_RECENT_BATCHES : options.keepRecentBatches;
  const title = options.title ?? true;
  const facts = options.facts ?? true;
  const turnSummary = options.turnSummary ?? false;
  const settle = options.settle ?? "now";

  // The loop itself: generate -> approval -> ask -> run tools -> generate, until the answer is final. Everything below is a
  // feature added to it as one edit, in the order they are applied; each knows nothing of the others.
  let graph = defaultGraph();

  // summarize: put a summary in place of the earlier turns before a model call, once the conversation is long. It goes in
  // front of every arrival at `generate` from another node (the entry, and the pass after a tool batch). The loop's own
  // "more to do" edge (generate -> generate) is left alone: that is the same pass going round again, not a new one.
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

  // afterwards: what is done once the answer is final, before the turn ends: the facts worth keeping. It replaces the "final
  // answer" exit, so the answer is on the record before the side call starts, and an operation that fails never changes it.
  // With `settle: "later"` it is there for a title alone too: it hands what still runs alongside to `settled()` instead of
  // the end.
  if (facts || turnSummary || (title && settle === "later")) {
    const nodes = [
      ...(facts ? [new FactExtraction({ kinds: options.kinds ?? null })] : []),
      ...(turnSummary ? [new TurnSummary()] : []),
    ];
    const afterwards = new Afterwards(nodes, { later: settle === "later" });
    graph = graph.replace(GENERATE, "final answer", to(afterwards, { when: isFinalAnswer(), label: "final answer" }), {
      nodes: [afterwards.transitions(to(END.completed))],
    });
    // the exit guard's way out is the same: an allowed exit does the afterwards work too
    graph = graph.replace(EXIT_GUARD, "exit allowed", to(afterwards, { label: "exit allowed" }));
  }

  // triage: a classifier the caller gives runs before everything else in the loop, so a graph built from this one can
  // branch on its label. It goes where the graph began (the summarize node, if there is one).
  if (options.triage !== undefined && options.triage !== null) {
    graph = graph.prepend(options.triage);
  }

  // title: started alongside the loop as the turn starts (it reads only the request, so it need not wait for the answer),
  // and joined by the graph before the turn ends or suspends. The first title goes in front of it: the conversation has a
  // name before any model has answered (the first sentence of what the person said, with no model call); the model's
  // replaces it, and if that fails the first sentence stays. They are applied last so they run first of all.
  if (title) {
    graph = graph
      .prepend(new Alongside([new Title({ once: true, guidance: options.titleGuidance ?? null })]))
      .prepend(new FirstTitle());
  }

  return graph.named("agent-kit.conversation");
}
