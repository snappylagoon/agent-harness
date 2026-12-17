/**
 * `CliHarness`: a coding CLI, run as a process, as a harness.
 *
 * It starts the CLI in `cwd` with a clean environment, gives its binding the prompt on stdin, reads the lines it prints,
 * and reports them as signals, so `drive` makes of them the same events, records and spend as for our own loop. Three
 * pieces, each written once for every CLI:
 *
 * - the **process** (`Process.ts`): started, read as lines, stopped completely;
 * - the **normaliser** (`Normaliser.ts`): what the CLI printed becomes what a harness reports;
 * - the **host** (`../Host.ts`): what we give the CLI (our tools, over MCP) and what we answer when it asks (a person's
 *   approval before a tool runs, and the questions of `ask_user_question`).
 *
 * What is CLI-specific is the binding's (`IAiCliBinding`): the arguments, the prompt, how to read a line, what the CLI calls
 * our tools, and the *channel*: `hostArgv`, how it is told where our endpoint is and which tool to ask before it runs one.
 * A CLI with no such channel cannot be held to our approvals, and runs with `approvals: none`.
 *
 * The CLI is stopped at the turn's deadline: what is left of the budget's `maxSeconds` when it starts (or `deadline`), less
 * the time a person kept it waiting. Its state is a per-turn scratch directory, or `stateDir`, kept by the host between turns
 * so that the CLI's own session (its id is on the turn's `AiHarnessRun` record) can be taken up again. The agent's skills are
 * written as directories into the CLI's skills home there (`IAiCliBinding.skillsHome`): files the CLI reads, never run here.
 *
 * One instance runs **one turn at a time**: it keeps the turn's `unrecognised` lines, the `routeDescription` and the version
 * check on itself, so concurrent turns need one instance each.
 */

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { posix } from "node:path";

import { isAiCallError } from "@agent-harness/core/generation/index";
import type { AiResolvedModel } from "@agent-harness/core/models/index";
import { aiSkillRender } from "../../skills/Skill";
import type { AiSkill } from "../../skills/Skill";
import { elapsedSeconds } from "../../engine/Budget";
import type { AiAgentContext } from "../../records/Context";
import { failedEnd } from "../Host";
import { aiHarnessCapabilities, AiSignalHarness } from "../Port";
import type { IAiHarnessServices } from "../Services";
import type { AiHarnessSignal } from "../Signals";
import { AMBIENT_LOGIN, CREDENTIAL_CHAIN, RUNTIME, cliEnvironment } from "./Environment";
import type { AiCliEvent, AiCliUnrecognised } from "./Events";
import { AiCliHost } from "./Host";
import type { AiHostPlan, IAiCliNaming } from "./Host";
import { Normaliser } from "./Normaliser";
import { aiCliExit, isAiCliExit, runProcess } from "./Process";
import type { AiCliExit } from "./Process";
import { isAiCliModelEndpointBinding, isAiCliRefusal, isAiRouteResolver } from "./Route";
import type { AiCliLaunch, AiCliRefusal, AiHarnessProfile, IAiCliModelEndpoint } from "./Route";
import type { AsyncQueue } from "../Queue";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";

/** Everything about one CLI that the others do not share. */
export interface IAiCliBinding extends IAiCliNaming {
  readonly name: string;
  /** What to run, when no command is given. */
  readonly executable: string;
  /** Version prefixes whose output the binding was written from. */
  readonly recordedAgainst: readonly string[];
  /** The arguments that make the CLI print its version, for one whose stream does not say; `null` otherwise. */
  readonly versionArgv: readonly string[] | null;
  /**
   * What the version probe is started with besides the allowlisted environment: a CLI that checks the network on startup
   * is told not to, since a blocked network must not look like an unreadable version.
   */
  readonly versionEnv: Readonly<Record<string, string>>;

  /** The arguments after the executable: headless, machine-readable, and the CLI's own options. */
  argv(context: AiAgentContext, step: IAiHarnessServices, options: Readonly<Record<string, unknown>>): string[];

  /** What the CLI is started with to run on a model: its environment and arguments, or why it cannot. */
  route(resolved: AiResolvedModel, scratch: string): AiCliLaunch | AiCliRefusal;

  /** What the CLI's environment adds to be told about our endpoint, for one that is not told by a file. */
  hostEnv(plan: AiHostPlan): Record<string, string>;

  /**
   * The arguments that tell the CLI where our endpoint is, what it may run without asking, and which tool to ask before it
   * runs any other: the channel.
   */
  hostArgv(plan: AiHostPlan): string[];

  /** Where the CLI finds the skills it is given, one directory each, in the turn's state directory. */
  skillsHome(scratch: string): string;

  /** The arguments that load those skills, for a CLI that does not find them in its skills home by itself. */
  skillsArgv(directories: readonly string[]): string[];

  prompt(context: AiAgentContext): string | null;

  parse(line: string): AiCliEvent[];

  /**
   * The environment of the ambient route, when it is not the default allowlist (`cliEnvironment()`, which also copies the
   * model keys): a binding that must not pass a key to its child names its own.
   */
  environment?(): Record<string, string>;
}

export type CliHarnessOptions = {
  readonly cwd: string;
  readonly command?: readonly string[] | null;
  readonly env?: Readonly<Record<string, string>> | null;
  readonly options?: Readonly<Record<string, unknown>> | null;
  readonly deadline?: number | null;
  readonly profile?: AiHarnessProfile | null;
  readonly model?: string | null;
  readonly stateDir?: string | null;
  /** Runs before the CLI starts: a refusal (`code`, `message`) ends the turn failed, `null` lets it run (a signed-out login). */
  readonly preflight?: (() => Promise<{ readonly code: string; readonly message: string } | null>) | null;
};

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.map((t) => String(t)) : [];
}

export class CliHarness extends AiSignalHarness {
  /** The process stops itself at the deadline and is reaped (`Process.ts`): its end, not `drive`'s, counts. */
  override grace = 15;

  override capabilities = aiHarnessCapabilities({
    approvals: "hold",
    needs: new Set(["cli", "filesystem"]),
  });

  readonly binding: IAiCliBinding;

  readonly cwd: string;

  readonly command: string[] | null;

  readonly address: string | null;

  readonly baseEnv: Record<string, string> | null;

  readonly env: Record<string, string>;

  versionChecked = false;

  /** Where the last turn ran, for a person. */
  routeDescription: string | null = null;

  readonly options: Record<string, unknown>;

  readonly deadline: number | null;

  readonly stateDir: string | null;

  private readonly preflight: CliHarnessOptions["preflight"];

  /** The lines of the last run that the binding did not read. */
  unrecognised: string[] = [];

  protected host: AiCliHost | null = null;

  private halt: (() => void) | null = null;

  /**
   * Without `profile` or `model` the CLI runs on whatever its environment gives it (the *ambient* route). With a
   * `<provider>:<model>` address as `model` (or a profile that names one) it runs on that, resolved by the agent's client
   * at each turn, and on nothing else. The ambient route reads the person's own CLI settings (a tool pre-allowed there
   * runs without asking); only a route keeps the CLI to our approvals.
   *
   * `deadline` is seconds; none, what is left of the turn's `maxSeconds`. `options.tools` are the CLI's built-ins it may use
   * and `options.allowed` those of them that run unasked. `stateDir` keeps the CLI's state (its session transcript) after
   * the turn; none, it is a scratch directory removed with the turn. `cwd` is this turn's folder (the host gives the bound project's
   * folder per turn); `options.resume` is taken up only when `options.resumeCwd` (where that session started) is the same folder.
   */
  constructor(binding: IAiCliBinding, config: CliHarnessOptions) {
    super();
    const profile = config.profile ?? null;
    const model = config.model ?? null;
    if (profile !== null && model !== null) {
      throw new Error("give a profile or a model, not both");
    }
    if (profile !== null && profile.harness !== binding.name) {
      throw new Error(`profile '${profile.name}' is for ${profile.harness}, not ${binding.name}`);
    }
    this.binding = binding;
    this.name = binding.name;
    this.cwd = config.cwd;
    this.command = config.command !== undefined && config.command !== null ? [...config.command] : null;
    this.address = profile !== null ? profile.model : model;
    this.baseEnv = config.env !== undefined && config.env !== null ? { ...config.env } : null;
    // the ambient route (no address) runs on the person's own login: a key in the host's environment is not copied (`AMBIENT_LOGIN`)
    this.env = this.baseEnv ?? binding.environment?.() ?? cliEnvironment(null, { names: AMBIENT_LOGIN });
    this.options = { ...config.options };
    // a CLI keeps its session under the absolute cwd it was started in (Claude Code resumes only there): a stored session id
    // whose cwd (`resumeCwd`) is not this turn's cwd is not resumed, the CLI starts a fresh session
    const startedIn = this.options.resumeCwd;
    delete this.options.resumeCwd;
    if (this.options.resume && typeof startedIn === "string" && resolve(startedIn) !== resolve(this.cwd)) {
      delete this.options.resume;
    }
    this.deadline = config.deadline ?? null;
    this.stateDir = config.stateDir ?? null;
    this.preflight = config.preflight ?? null;
  }

  /**
   * Stop the run in flight: the process tree is killed and the generator's wait ends. A JavaScript generator cannot be
   * closed while it awaits, so `drive` calls this first (Python cancelled the waiting task).
   */
  override stop(): void {
    this.halt?.();
  }

  override held(): number {
    return this.host !== null ? this.host.held() : 0;
  }

  /** The CLI's built-ins the host knows of this turn: `options.tools`; a harness whose CLI asks about more may add them. */
  protected builtinsFor(_step: IAiHarnessServices): string[] {
    return strings(this.options.tools);
  }

  /** The seconds the CLI may run this turn: `deadline`, else what is left of the budget's `maxSeconds`. */
  deadlineFor(context: AiAgentContext, step: IAiHarnessServices): number | null {
    if (this.deadline !== null) {
      return this.deadline;
    }
    if (context.budget.maxSeconds === null) {
      return null;
    }
    return Math.max(0, context.budget.maxSeconds - elapsedSeconds(context, step.clock.now()));
  }

  override async *signals(
    context: AiAgentContext,
    step: IAiHarnessServices,
  ): AsyncGenerator<AiHarnessSignal, void, undefined> {
    const host = new AiCliHost(this.binding, step, this.builtinsFor(step), {
      allowed: strings(this.options.allowed),
      context,
    });
    this.host = host;
    const risky = host.refusal();
    if (risky.length > 0) {
      yield failedEnd(
        "cli_approval_unavailable",
        `${this.name} would hold ${risky.join(", ")}, which can change things, and nobody can approve a call here`,
      );
      return;
    }
    const command = this.command ?? resolveExecutable(this.binding.executable);
    if (command === null) {
      yield failedEnd("cli_not_found", `\`${this.binding.executable}\` is not installed here`);
      return;
    }
    const refused = this.preflight ? await this.preflight() : null;
    if (refused !== null) {
      yield failedEnd(refused.code, refused.message);
      return;
    }
    const unsupported = await this.unsupportedVersion(command);
    if (unsupported !== null) {
      yield failedEnd("cli_version_unsupported", unsupported);
      return;
    }
    const deadline = this.deadlineFor(context, step);
    let scratch: string;
    let ownScratch = false;
    if (this.stateDir !== null) {
      await mkdir(this.stateDir, { recursive: true });
      scratch = this.stateDir;
    } else {
      scratch = await mkdtemp(join(tmpdir(), "atlas-cli-"));
      ownScratch = true;
    }
    try {
      let launch: AiCliLaunch | null = null;
      if (this.address !== null) {
        const routed = await this.route(step, scratch);
        if (isAiCliRefusal(routed)) {
          yield failedEnd(routed.code, routed.message);
          return;
        }
        launch = routed;
        this.routeDescription = launch.description;
        for (const [relative, content] of Object.entries(launch.files)) {
          const target = join(scratch, relative);
          await mkdir(dirname(target), { recursive: true });
          await writeFile(target, content, "utf-8");
        }
      }
      let skills: string[];
      try {
        skills = await writeSkills(context.skills, this.binding.skillsHome(scratch));
      } catch (error) {
        yield failedEnd("cli_skill_invalid", error instanceof Error ? error.message : String(error));
        return;
      }
      yield* this.runCli(context, step, host, command, launch, deadline, this.binding.skillsArgv(skills));
    } finally {
      if (ownScratch) {
        // a folder that cannot be removed (a file still locked) is left to the system's temp cleanup
        await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }

  /** Why the CLI's version was not recorded against, for a CLI whose stream does not say it; once per harness. */
  private async unsupportedVersion(command: readonly string[]): Promise<string | null> {
    const versionArgv = this.binding.versionArgv;
    if (versionArgv === null || this.versionChecked) {
      return null;
    }
    let version = "";
    let read = false;
    // a CLI that has not run for a while may be slow once: the second try is the answer
    for (let attempt = 0; attempt < 2; attempt += 1) {
      const printed: string[] = [];
      let exit: AiCliExit | null = null;
      try {
        for await (const item of runProcess([...command, ...versionArgv], {
          cwd: this.cwd,
          env: { ...this.env, ...this.binding.versionEnv },
          deadline: 20,
        })) {
          if (isAiCliExit(item)) {
            exit = item;
          } else {
            printed.push(item);
          }
        }
      } catch (error) {
        const name = error instanceof Error ? error.name : "Error";
        const message = error instanceof Error ? error.message : String(error);
        return `${this.name}'s version could not be read (${name}: ${message})`;
      }
      if (exit !== null && !exit.timedOut) {
        // a CLI may print it on either stream
        version = (printed.join(" ") || exit.stderr).trim();
        read = true;
        break;
      }
    }
    if (!read) {
      return `${this.name}'s version could not be read (no answer in 20 s, twice)`;
    }
    if (!this.binding.recordedAgainst.some((prefix) => version.startsWith(prefix))) {
      return `${this.name} ${version || "?"} was not recorded against: ${this.binding.recordedAgainst.join(", ")}`;
    }
    this.versionChecked = true;
    return null;
  }

  /** The address as it means now, rendered by the binding. */
  private async route(step: IAiHarnessServices, scratch: string): Promise<AiCliLaunch | AiCliRefusal> {
    if (!isAiRouteResolver(step.generator)) {
      return { code: AiErrorCode.CliRouteUnresolvable, message: "the agent's client cannot say what an address means" };
    }
    const resolved = await step.generator.resolve(String(this.address));
    if (isAiCallError(resolved)) {
      return { code: AiErrorCode.CliRouteUnresolvable, message: resolved.message };
    }
    return this.binding.route(resolved, scratch);
  }

  private async *runCli(
    context: AiAgentContext,
    step: IAiHarnessServices,
    host: AiCliHost,
    command: readonly string[],
    launch: AiCliLaunch | null,
    deadline: number | null,
    skills: readonly string[],
  ): AsyncGenerator<AiHarnessSignal, void, undefined> {
    let env: Record<string, string> = this.env;
    if (launch !== null) {
      // a route: the credential chain and what a process needs, and what the route says
      const base = this.baseEnv ?? cliEnvironment(null, { names: [...RUNTIME, ...CREDENTIAL_CHAIN] });
      env = { ...base, ...launch.env };
    }
    let modelEndpoint: IAiCliModelEndpoint | null = null;
    if (launch !== null && launch.modelEndpoint) {
      if (!isAiCliModelEndpointBinding(this.binding)) {
        yield failedEnd("cli_route_unsupported", `${this.name} has no endpoint to serve ${this.address} through`);
        return;
      }
      try {
        modelEndpoint = await this.binding.startModelEndpoint(step.generator, String(this.address));
      } catch (error) {
        // a port that cannot be bound: the turn ends, never throws
        const name = error instanceof Error ? error.name : "Error";
        const message = error instanceof Error ? error.message : String(error);
        yield failedEnd("cli_model_endpoint_unavailable", `the model endpoint did not start: ${name}: ${message}`);
        return;
      }
      env = { ...env, ...modelEndpoint.env };
    }
    try {
      yield* this.hosted(context, step, host, command, launch, deadline, skills, env);
    } finally {
      if (modelEndpoint !== null) {
        // after the process: the CLI calls the model until it ends
        await modelEndpoint.stop();
      }
    }
  }

  private async *hosted(
    context: AiAgentContext,
    step: IAiHarnessServices,
    host: AiCliHost,
    command: readonly string[],
    launch: AiCliLaunch | null,
    deadline: number | null,
    skills: readonly string[],
    baseEnv: Readonly<Record<string, string>>,
  ): AsyncGenerator<AiHarnessSignal, void, undefined> {
    const plan = await host.open();
    try {
      const env = { ...baseEnv, ...this.binding.hostEnv(plan) };
      const options = this.stateDir !== null ? { ...this.options, persist: true } : this.options;
      const argv = [
        ...command,
        ...this.binding.argv(context, step, options),
        ...(launch !== null ? launch.argv : []),
        ...this.binding.hostArgv(plan),
        ...skills,
      ];
      const normaliser = new Normaliser({
        address: context.settings.modelId,
        starts: (name) => host.starts(name),
        route: launch !== null ? launch.description : null,
      });
      this.unrecognised = [];
      const prompt = this.binding.prompt(context);
      const stop = new AbortController();
      const pump = this.pump(argv, env, prompt, host.inbox, deadline, () => host.held(), stop.signal);
      this.halt = (): void => {
        stop.abort();
        host.inbox.put({ type: "stopped" });
      };
      let checked = false;
      try {
        while (true) {
          const item = await host.inbox.get();
          if (typeof item === "object" && item !== null && "type" in item && item.type === "stopped") {
            return;
          }
          if (typeof item === "object" && item !== null && "type" in item && item.type === "exit") {
            // before the end: `drive` stops there
            this.unrecognised = normaliser.unrecognised.map((u: AiCliUnrecognised) => u.line);
            yield* normaliser.finish(item as AiCliExit);
            return;
          }
          if (typeof item === "string") {
            let events: AiCliEvent[];
            try {
              events = this.binding.parse(item);
            } catch (error) {
              // a shape the binding did not expect
              if (error instanceof TypeError || error instanceof RangeError || error instanceof SyntaxError) {
                events = [{ type: "unrecognised", line: item, why: `unreadable: ${error.name}` }];
              } else {
                throw error;
              }
            }
            yield* normaliser.feed(events);
            if (!checked && normaliser.version !== null) {
              checked = true;
              const seen = normaliser.version;
              if (!this.binding.recordedAgainst.some((prefix) => seen.startsWith(prefix))) {
                yield failedEnd(
                  "cli_version_unsupported",
                  `${this.name} ${seen} was not recorded against: ${this.binding.recordedAgainst.join(", ")}`,
                );
                return;
              }
            }
          } else {
            host.stash(item as Parameters<AiCliHost["stash"]>[0]);
          }
          const [released, ended] = host.release(normaliser);
          yield* released;
          if (ended) {
            return;
          }
        }
      } finally {
        // the process and its tree are stopped before this ends
        this.halt = null;
        stop.abort();
        await pump;
      }
    } finally {
      await host.aclose();
    }
  }

  /** The process's lines, and then its exit, into the inbox. */
  protected async pump(
    argv: readonly string[],
    env: Readonly<Record<string, string>>,
    prompt: string | null,
    inbox: AsyncQueue<unknown>,
    deadline: number | null,
    held: () => number,
    signal: AbortSignal,
  ): Promise<void> {
    try {
      for await (const item of runProcess(argv, { cwd: this.cwd, env, stdin: prompt, deadline, held, signal })) {
        inbox.put(item);
      }
    } catch (error) {
      // a process that could not start, a line too long: the turn must still end
      const name = error instanceof Error ? error.name : "Error";
      const message = error instanceof Error ? error.message : String(error);
      inbox.put(aiCliExit(null, `${name}: ${message}`));
    }
  }
}

/** Each skill as a directory of `home`: its `SKILL.md` (its name, description and body) and its files. */
async function writeSkills(skills: readonly AiSkill[], home: string): Promise<string[]> {
  const written: string[] = [];
  for (const skill of skills) {
    const directory = join(home, relative(skill.name));
    const files: Record<string, string> = { "SKILL.md": skillMd(skill), ...skill.files };
    for (const [name, content] of Object.entries(files)) {
      const target = join(directory, relative(name));
      await mkdir(dirname(target), { recursive: true });
      await writeFile(target, content, "utf-8");
    }
    written.push(directory);
  }
  return written;
}

/** A skill's path must stay inside its directory: an absolute path, a `..` or a backslash is refused. */
function relative(path: string): string {
  const parts = path.split("/");
  if (!path || posix.isAbsolute(path) || /^[A-Za-z]:/.test(path) || parts.includes("..") || path.includes("\\")) {
    throw new Error(`a skill's path must stay inside its directory: '${path}'`);
  }
  return path;
}

function skillMd(skill: AiSkill): string {
  const description = skill.description.split(/\s+/).filter(Boolean).join(" ") || skill.name;
  return `---\nname: ${skill.name}\ndescription: ${description}\n---\n\n${aiSkillRender(skill)}\n`;
}

function resolveExecutable(executable: string): string[] | null {
  const found = Bun.which(executable);
  return found !== null ? [found] : null;
}
