/**
 * The harness bindings: one module per coding CLI, holding what is its own and nothing shared.
 *
 * `agent/harness/cli` is what every binding uses (the process, the host, the normaliser, the route); a binding says only
 * how its CLI is started, what it prints, how it is told about our tools, and which models it can run on.
 */

export { ClaudeCodeBinding } from "./ClaudeCode";
export { CodexBinding } from "../codex/Binding";
export { PiBinding } from "./Pi";
