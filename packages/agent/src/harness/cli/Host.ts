/**
 * The host side of a CLI turn: what we give the CLI, and what we answer when it asks. Shared by every binding.
 *
 * A coding CLI runs its own loop, and three kinds of things cross to us while it does:
 *
 * | It does | We answer | Through |
 * |---|---|---|
 * | calls a tool of ours | run it with the agent's runtime, enabled tools and timeouts | `call` |
 * | asks before it runs a tool that could change something | put an **approval ask** (`askToolApproval`) to a person, for the exact input | `approve` |
 * | calls `ask_user_question` | put the **questions** to a person; their answer is the tool's result | `question` |
 *
 * All three reach the turn as signals: what a person was asked and what they said, so `drive` makes the same events, records
 * and spend as for our own loop. Nothing here knows which CLI it is: the CLI-specific part is a *channel*, how a given CLI
 * is told where our endpoint is and which tool to ask before it runs one (`IAiCliBinding.hostArgv`), and what it calls our
 * tools (`cliTool`, `plain`, `callIdKey`).
 *
 * **What is pre-allowed and what asks.** A tool of ours that needs no approval, a read-only built-in, and a built-in the run
 * allows (`allowed`: a coding turn's, which nobody may be there to approve) runs without asking. Everything else, a tool of
 * ours that needs a person's yes and any built-in that can write, makes the CLI ask first. A CLI that could write is never
 * started when nobody can approve (`refusal`).
 *
 * **A question about a call waits for the call.** A CLI may ask about a call before it has printed it, and a call exists only
 * once its message is whole, so what a person is asked and says is held (`stash`) until the normaliser says the call exists
 * (`release`).
 *
 * Python's `async with host as plan` is `const plan = await host.open(); try { ... } finally { await host.aclose(); }`.
 */

import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { ASK_TOOL_APPROVAL, startServing } from "../../tools/Serve";
import type { AiServedTools } from "../../tools/Serve";
import type { AiAgentContext } from "../../records/Context";
import { SKILLS_TOOL } from "../../SkillsTool";
import { AiHost, READ_ONLY_BUILTINS, failedEnd } from "../Host";
import type { IAiToolNaming } from "../Host";
import type { IAiHarnessServices } from "../Services";

/** What the host needs to know of a CLI: what it calls our server and our tools, and how it tags a call. */
export interface IAiCliNaming extends IAiToolNaming {
  /** What the CLI calls our MCP server. */
  readonly server: string;
  /** The `_meta` field the CLI tags each MCP tool call with. */
  readonly callIdKey: string;
  /** The CLI's own built-in that loads skills, when it has one (`skills_builtin`). */
  readonly skillsBuiltin?: string | null;
}

/**
 * What the CLI is configured with for this turn: our endpoint's config (a file, never an argument, since it holds the
 * token), the tools it may run without asking (in the CLI's own names), and the tool it asks before it runs any other.
 */
export type AiHostPlan = {
  readonly config: string;
  readonly allowed: readonly string[];
  readonly approvalTool: string | null;
  /** The turn's own directory: a binding may write what the CLI loads into it. */
  readonly directory: string;
  /** Our endpoint, for a CLI that is told by its environment. */
  readonly url: string;
  /** The endpoint's bearer token: a secret, never logged. */
  readonly token: string;
  /** Every tool the CLI may use, ours and its own, in its names. */
  readonly tools: readonly string[];
  /**
   * The shell commands it never runs (`permissions.denyCommands`), for a CLI that checks them itself before it decides a
   * command needs no asking (Claude Code's PreToolUse hook); none: no rules.
   */
  readonly commandRules: readonly string[];
};

/** The bearer token of an endpoint, read from the config it hands a CLI (the endpoint keeps the token private). */
function tokenOf(served: AiServedTools): string {
  const servers = served.endpoint.config.mcpServers;
  const first = Object.values(servers)[0];
  const header = first?.headers.Authorization ?? "";
  return header.startsWith("Bearer ") ? header.slice("Bearer ".length) : "";
}

/** `AiHost` for a coding CLI: our tools are served to it over a local MCP endpoint, for as long as the turn lasts. */
export class AiCliHost extends AiHost {
  private readonly cli: IAiCliNaming;

  private served: AiServedTools | null = null;

  private directory: string | null = null;

  constructor(
    naming: IAiCliNaming,
    step: IAiHarnessServices,
    builtins: readonly string[] = [],
    options: { allowed?: readonly string[]; context?: AiAgentContext | null } = {},
  ) {
    super(naming, step, builtins, options);
    const native = naming.skillsBuiltin ?? null;
    const context = options.context ?? null;
    if (context !== null && (context.skills?.length ?? 0) > 0 && native !== null && this.builtins.includes(native)) {
      // The CLI loads the agent's skills itself, from its skills home, files beside them (`CliHarness`): our `skills` tool
      // would be a second way in, listing paths that are not where the CLI has them. A CLI with no such built-in (a
      // Standard agent's has none) keeps ours.
      this.offeredTools.delete(SKILLS_TOOL);
      this.specs.delete(SKILLS_TOOL);
      this.asks.delete(SKILLS_TOOL);
    }
    this.cli = naming;
  }

  /** Whether this host has any `agha` tools to serve over MCP. */
  get hasTools(): boolean {
    return this.offeredTools.size > 0;
  }

  /** Start serving our tools, and write the endpoint's config where the CLI will read it. */
  async open(): Promise<AiHostPlan> {
    this.served = await startServing({
      name: this.cli.server,
      tools: [...this.offeredTools.values()].map((spec) => spec.tool),
      call: (tool, args, toolUseId) => this.call(tool, args, toolUseId),
      ...(this.canDecide ? { toolApproval: (request) => this.approve(request) } : {}),
      callIdKey: this.cli.callIdKey,
    });
    try {
      // the config file's directory, removed with the turn
      const directory = await mkdtemp(join(tmpdir(), "agent-kit-cli-"));
      this.directory = directory;
      const config = join(directory, "mcp.json");
      await writeFile(config, JSON.stringify(this.served.endpoint.config), "utf-8");
      const allowed = [
        ...[...this.offeredTools.keys()].filter((n) => !this.asks.has(n)).map((n) => this.cli.cliTool(n)),
        ...this.builtins.filter((t) => !this.ruled.has(t) && (READ_ONLY_BUILTINS.has(t) || this.preallowed.has(t))),
      ];
      return {
        config,
        allowed,
        approvalTool: this.canDecide ? this.cli.cliTool(ASK_TOOL_APPROVAL) : null,
        directory,
        url: this.served.endpoint.url,
        token: tokenOf(this.served),
        tools: [...[...this.offeredTools.keys()].map((n) => this.cli.cliTool(n)), ...this.builtins],
        commandRules: this.screened.size > 0 ? this.commandRules : [],
      };
    } catch (error) {
      // a half-made host is stopped here: a failed open is never closed by its caller
      await this.aclose();
      throw error;
    }
  }

  /** The endpoint closes with the turn, and the config's directory is removed. */
  async aclose(): Promise<void> {
    const directory = this.directory;
    this.directory = null;
    try {
      if (directory !== null) {
        await rm(directory, { recursive: true, force: true });
      }
    } finally {
      // a folder that cannot be removed (a locked file on Windows) must not leave the endpoint running
      const served = this.served;
      this.served = null;
      if (served !== null) {
        await served.stop();
      }
    }
  }

  async [Symbol.asyncDispose](): Promise<void> {
    await this.aclose();
  }
}

export { READ_ONLY_BUILTINS, failedEnd };
