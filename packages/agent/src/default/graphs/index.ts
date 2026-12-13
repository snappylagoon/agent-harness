/**
 * The default graphs, one module each: `Default` and `Conversation`. The wiring is all that is in them.
 *
 * What follows is the port of `graphs.md`: the graphs as their definitions say, written from the graphs themselves
 * (`graph.describe()` and `graph.toMermaid()`). `tests/agent/DefaultGraphs.test.ts` fails when this stops matching them.
 * Do not edit it by hand: run the test, and copy what it prints.
 *
 * The kit's cancel route and the turn `canceled` and `failed` outcomes end are in the text and left out of the diagram,
 * since every node has them.
 *
 * ## agent-kit.default
 *
 * ```text
 * graph agent-kit.default
 * entry: generate · closer: close (it runs before every end)
 *
 * for every node, first:
 *   cancel: a cancel was asked for and nothing is in flight → end canceled
 * a node that returns failed or canceled → end failed or canceled, before its transitions are asked
 * before a model call (generate): steps, tokens, cost or seconds spent → end exhausted
 *
 * generate
 *   tool calls: the answer asks for tools → approval
 *   guard the exit: (the answer is final and the turn has hooks) → exit_guard
 *   final answer: the answer is final → end completed
 *   more to do: otherwise → generate
 *
 * approval
 *   ask → ask
 *
 * exit_guard
 *   kept going: a hook kept the turn going → generate
 *   exit allowed: otherwise → end completed
 *
 * ask
 *   run_tools → run_tools
 *
 * run_tools
 *   next pass → generate
 * ```
 *
 * ```mermaid
 * flowchart TD
 *     generate["generate"]
 *     approval["approval"]
 *     exit_guard["exit_guard"]
 *     ask["ask"]
 *     run_tools["run_tools"]
 *     generate -->|"tool calls"| approval
 *     generate -->|"guard the exit"| exit_guard
 *     generate -->|"final answer"| end_completed
 *     generate -->|"more to do"| generate
 *     approval -->|"ask"| ask
 *     exit_guard -->|"kept going"| generate
 *     exit_guard -->|"exit allowed"| end_completed
 *     ask -->|"run_tools"| run_tools
 *     run_tools -->|"next pass"| generate
 *     end_completed(["end: completed"])
 * ```
 *
 * ## agent-kit.conversation
 *
 * ```text
 * graph agent-kit.conversation
 * entry: first_title · closer: close (it runs before every end)
 *
 * for every node, first:
 *   cancel: a cancel was asked for and nothing is in flight → end canceled
 * a node that returns failed or canceled → end failed or canceled, before its transitions are asked
 * before a model call (generate): steps, tokens, cost or seconds spent → end exhausted
 *
 * first_title
 *   alongside → alongside
 *
 * alongside
 *   summarize → summarize
 *
 * summarize
 *   generate → generate
 *
 * generate
 *   tool calls: the answer asks for tools → approval
 *   guard the exit: (the answer is final and the turn has hooks) → exit_guard
 *   final answer: the answer is final → afterwards
 *   more to do: otherwise → generate
 *
 * approval
 *   ask → ask
 *
 * exit_guard
 *   kept going: a hook kept the turn going → summarize
 *   exit allowed: otherwise → afterwards
 *
 * afterwards
 *   completed → end completed
 *
 * ask
 *   run_tools → run_tools
 *
 * run_tools
 *   next pass → summarize
 * ```
 *
 * ```mermaid
 * flowchart TD
 *     first_title["first_title"]
 *     alongside["alongside"]
 *     summarize["summarize"]
 *     generate["generate"]
 *     approval["approval"]
 *     exit_guard["exit_guard"]
 *     afterwards["afterwards"]
 *     ask["ask"]
 *     run_tools["run_tools"]
 *     first_title -->|"alongside"| alongside
 *     alongside -->|"summarize"| summarize
 *     summarize -->|"generate"| generate
 *     generate -->|"tool calls"| approval
 *     generate -->|"guard the exit"| exit_guard
 *     generate -->|"final answer"| afterwards
 *     generate -->|"more to do"| generate
 *     approval -->|"ask"| ask
 *     exit_guard -->|"kept going"| summarize
 *     exit_guard -->|"exit allowed"| afterwards
 *     afterwards -->|"completed"| end_completed
 *     ask -->|"run_tools"| run_tools
 *     run_tools -->|"next pass"| summarize
 *     end_completed(["end: completed"])
 * ```
 */

export { conversationGraph } from "./Conversation";
export type { ConversationGraphOptions } from "./Conversation";
export { defaultGraph } from "./Default";
