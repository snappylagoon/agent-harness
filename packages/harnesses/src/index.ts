import { CliHarness } from "@agent-harness/agent/harness/cli/index";
import type { CliHarnessOptions, IAiCliBinding } from "@agent-harness/agent/harness/cli/index";
import {
  aiHarnessCapabilities,
  namedEntry,
  type AiHarnessCapabilities,
  type AiHarnessEntry,
  type AiHarnessRegistry,
  type IAiHarness,
} from "@agent-harness/agent";
import { ClaudeCodeBinding, PiBinding } from "./bindings";
import { CODEX_CAPABILITIES, CodexAppServerHarness } from "./codex/AppServerHarness";
import { CodexBinding } from "./codex/Binding";

export { discoverCodexModels, readCodexAccountUsage, parseCodexAccountUsage } from "./codex/Account";
export { codexRuntime } from "./codex/Runtime";
export { codexPermissionsFor } from "./codex/Binding";
export { claudePermissionMode } from "./bindings/ClaudeCode";
export { CodexApprovalPolicy, CodexModelRouteKind, CodexSandbox, nativeCodexModelId, type CodexModelRoute } from "./codex/Protocol";
export { discoverAntigravityModels, parseAntigravityAccountUsage, parseAntigravityModels, readAntigravityAccountUsage, type AntigravityAccountUsage } from "./acp/AntigravityAccount";
export { ANTIGRAVITY_RUNTIME_BUILD_ENV, antigravityRuntime, captureAntigravityRuntime, antigravityBuildRuntime, antigravityBuildEnvironment, type AntigravityRuntime } from "./acp/AntigravityRuntime";

/**
 * Harnesses: what is one coding CLI's own.
 *
 * `agent/harness/` holds the port (`IAiHarness`, `AiSignalHarness`, `IAiHarnessServices`), the signals every harness
 * reports in, `drive`, which turns them into events, and `cli/`, the machinery every CLI shares: the process, the host,
 * the normaliser and `CliHarness`. What is left, and lives here, is a binding per CLI: how it is started, what it prints,
 * how it is told about our tools, and which models it can run on. A binding may import only what a harness may: `core/`,
 * `tools/`, and from `agent/` the harness port, the records and the identity: never the engine, the defaults or the
 * surface. `agent/` never imports this package.
 *
 * **Experimental** (docs/EXPERIMENTAL.md): `PiBinding`, `CodexBinding` and `model-gateway/`: no stability promise, not in the default plugins
 * file, and `host.doctor()` warns when their plugins are loaded. `ClaudeCodeBinding` is not experimental.
 *
 * - `bindings/`: `ClaudeCodeBinding`, `CodexBinding` and `PiBinding` (with the extension that makes Pi a client of our endpoint)
 * - `model-gateway/`: the local gateway (codecs `anthropic`, `openai-chat`, `openai-responses`) that lets Claude Code and Codex run on a model that is not their vendor's
 * - `registerHarnesses(registry)`: adds the three to an `AiHarnessRegistry`, so a name can be turned into the harness
 * - `registerHarnessNames(registry)`: `claude_code`, `pi`, `codex` and `strands` by name only, for a process that dispatches their
 *   turns and never runs one (a session worker, which has no Strands)
 *
 * ## Known limitations of the CLI harnesses, compared with our own graph
 *
 * A CLI harness runs a program that has its own loop, its own prompt and its own tools, and reports what it did. Our own
 * graph (`InternalHarness`) *is* the loop. So some of what the graph gives an agent a CLI harness cannot, or gives less
 * honestly:
 *
 * - **`model.requested` is our request, not the CLI's.** Its context is rebuilt from our records; the CLI sent its own
 *   system prompt, tool definitions and compaction. Do not read it as what the model was sent.
 * - **Request settings are ignored**: `temperature`, `topP`, stop sequences, `reasoning` and `maxOutputTokens` do not reach
 *   the model (a binding sends the model and the turn limit, and only `thinking` for Pi through an option).
 * - **No graph, no routing, no forced tool choice**: `graph` and assistant routing are refused (`harness_has_no_graph`).
 * - **The step budget** is judged when the CLI's model call *starts*; Claude is also given `--max-turns`, Pi has none.
 *   The seconds budget is the CLI's deadline; a CLI still running then is stopped and the turn ends exhausted.
 * - **The CLI's session id, models, version and vendor cost** are on the turn's `AiHarnessRun` as the CLI says them; the
 *   vendor's cost is information, never spend, so `maxCostUsd` still counts only priced tokens.
 * - **Unrecognised lines** live on the harness object (`CliHarness.unrecognised`), not in the records or events.
 * - **Results are text**: an image or a blob a CLI returned is a string; a failed turn keeps the error message, not stderr.
 * - **Context management**: the CLI compacts its own history; the next turn replays only what was *said*, not tool traffic, as the
 *   conversation the model would be shown (our summary stands in for what it covers, never injected twice) and bounded
 *   (`REPLAY_TOKENS`). `docs/COMPACTION.md`.
 * - **Safe use**: give a CLI harness only agents with someone to approve (with no approver, a CLI that could write is not
 *   started: `cli_approval_unavailable`). Treat the CLI's read-only built-ins as read-only by name: the host pre-allows a
 *   fixed list (`Read`, `Grep`, `Glob`, `LS`, `read`, `grep`, `find`, `ls`).
 * - **A new CLI version** is refused until recorded (`cli_version_unsupported`): record its stream, diff the event types,
 *   add the prefix to `RECORDED_AGAINST`, and run a live check. A binding is one module in `bindings/`: `argv`, `prompt`,
 *   `parse(line)`, `route()`, `hostArgv` / `hostEnv`, and the versions it was recorded against.
 *
 * Out of scope here: the `runtime/` layer and anything Strands-specific. `STRANDS_CAPABILITIES` copies what
 * the Strands harness reports (`graph: false`, `approvals: "hold"`, needs `network`); keep them equal.
 */

export { ClaudeCodeBinding, CodexBinding, PiBinding } from "./bindings";
export { CODEX_CAPABILITIES, CodexAppServerHarness } from "./codex/AppServerHarness";
export { AiModelGateway, startModelGateway } from "./model-gateway";

export const STRANDS = "strands";

// What the Strands harness reports of itself, which this package cannot import: keep them the same.
export const STRANDS_CAPABILITIES: AiHarnessCapabilities = aiHarnessCapabilities({
  graph: false,
  approvals: "hold",
  needs: new Set(["network"]),
});

type CliBindingClass = {
  new (): IAiCliBinding & { readonly codingTools: readonly string[] };
};

/**
 * What the spawn-per-turn CLI harnesses report (`CliHarness.capabilities`: Claude Code and Pi): approvals held, needing a CLI
 * and a filesystem. Pi reaches approvals only through our extension and has no resume or text deltas worth the name; Codex has its own
 * (`CODEX_CAPABILITIES`).
 */
export const CLI_CAPABILITIES: AiHarnessCapabilities = aiHarnessCapabilities({
  approvals: "hold",
  needs: new Set(["cli", "filesystem"]),
});

type CliEntry = {
  readonly binding: CliBindingClass;
  readonly description: string;
  readonly capabilities: AiHarnessCapabilities;
  readonly make: (binding: IAiCliBinding, config: CliHarnessOptions) => CliHarness;
};

const CLIS: readonly CliEntry[] = [
  { binding: ClaudeCodeBinding, description: "the claude CLI as the loop, with our tools reached over MCP", capabilities: CLI_CAPABILITIES, make: (b, c) => new CliHarness(b, c) },
  { binding: PiBinding, description: "the pi CLI as the loop, with our endpoint as an extension", capabilities: CLI_CAPABILITIES, make: (b, c) => new CliHarness(b, c) },
  // codex runs over `codex app-server` (JSON-RPC both ways), not as spawn-per-turn lines
  { binding: CodexBinding, description: "the codex CLI as the loop, over its app-server, with approvals held", capabilities: CODEX_CAPABILITIES, make: (b, c) => new CodexAppServerHarness(c, b as CodexBinding) },
];

function pick(options: Readonly<Record<string, unknown>>, camel: string, snake: string): unknown {
  return options[camel] ?? options[snake];
}

/**
 * A factory for a coding CLI, from a turn's harness options (camelCase; the snake_case spelling is accepted too):
 *
 * - `cwd`: the working directory (here by default); `model`: a `<provider>:<model>` address, or the CLI's own when left out
 * - `coding`: a coding turn, whose CLI has its coding built-ins (`binding.codingTools`), each running unasked
 * - `stateDir`: where the CLI keeps its state, kept across turns (a per-turn scratch directory by default);
 *   `sessionId` and `resume`: the CLI session to start under that id, or to take up
 * - `env`: the CLI's whole environment, instead of the allowlisted process one (a coding runtime gives it Bedrock-only
 *   credentials and the checkout's toolchains)
 * - `options`: the binding's own, such as the CLI's tools; they win over what `coding` sets
 */
function cli(entry: CliEntry): (options: Readonly<Record<string, unknown>>) => IAiHarness {
  return (options) => {
    const binding = new entry.binding();
    const own: Record<string, unknown> = {};
    if (options.coding) {
      own.tools = binding.codingTools;
      own.allowed = binding.codingTools;
    }
    const sessionId = pick(options, "sessionId", "session_id");
    if (sessionId) {
      own.sessionId = sessionId;
    }
    if (options.resume) {
      own.resume = options.resume;
    }
    const state = pick(options, "stateDir", "state_dir");
    const given = (options.options ?? {}) as Readonly<Record<string, unknown>>;
    return entry.make(binding, {
      cwd: String(options.cwd ?? "."),
      model: (options.model as string | null | undefined) ?? null,
      env: (options.env as Readonly<Record<string, string>> | null | undefined) ?? null,
      options: { ...own, ...given },
      stateDir: state ? String(state) : null,
    });
  };
}

/** Add the coding CLIs to `registry`: `claude_code`, `pi` and `codex`. */
export function registerHarnesses(registry: AiHarnessRegistry): AiHarnessRegistry {
  for (const cliEntry of CLIS) {
    const entry: AiHarnessEntry = {
      name: new cliEntry.binding().name,
      description: cliEntry.description,
      capabilities: cliEntry.capabilities,
      build: cli(cliEntry),
    };
    registry.register(entry);
  }
  return registry;
}

/**
 * Add `claude_code`, `pi`, `codex` and `strands` to `registry` by name only: what the session layer reads of each, and no way to
 * run one.
 */
export function registerHarnessNames(registry: AiHarnessRegistry): AiHarnessRegistry {
  for (const cliEntry of CLIS) {
    registry.register(namedEntry(new cliEntry.binding().name, cliEntry.description, cliEntry.capabilities));
  }
  return registry.register(namedEntry(STRANDS, "the Strands loop, on Bedrock", STRANDS_CAPABILITIES));
}

/**
 * What claude_code reports, and what is true on its ambient route (the person's own login). Approvals are held for OUR tools
 * (the permission prompt tool). A built-in the person pre-allowed in their own `~/.claude` settings runs unasked, which this
 * shape cannot say, so `approvals: "hold"` is not a promise about those: docs/HARNESSES.md, "Claude Code on your own login".
 * It needs the CLI and a filesystem; it needs no `network` of ours.
 */
export const CLAUDE_CODE_CAPABILITIES: AiHarnessCapabilities = aiHarnessCapabilities({
  approvals: "hold",
  needs: new Set(["cli", "filesystem"]),
});
export * from "./availability/index";

export * from "./acp";
