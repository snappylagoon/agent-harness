import { compareVersions } from "@agent-harness/core/Authoring";
import { CliImageInput } from "./Attachments";

import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { posix } from "node:path";

import { isAiCallError } from "@agent-harness/core/Authoring";
import type { AiResolvedModel } from "@agent-harness/core/Authoring";
import { aiSkillRender } from "../../skills/Skill";
import type { AiSkill } from "../../skills/Skill";
import { elapsedSeconds, hardSeconds } from "../../engine/Budget";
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
import type { AiCliInput } from "./Input";
import { aiCliExit, isAiCliExit, runProcess } from "./Process";
import type { AiCliExit, RunProcessOptions } from "./Process";
import { isAiCliModelEndpointBinding, isAiCliRefusal, isAiRouteResolver } from "./Route";
import type { AiCliLaunch, AiCliRefusal, AiHarnessProfile, IAiCliModelEndpoint } from "./Route";
import { promptContextResolved } from "./Prompt";
import { compactedForReplay, type CliReplayRequest } from "./Replay";
import type { CliReplayLimits } from "./Prompt";
import type { AsyncQueue } from "../Queue";
import { AiErrorCode } from "@agent-harness/core/ErrorCodes";

export interface IAiCliBinding extends IAiCliNaming {
  readonly name: string;
  readonly executable: string;
  /** The oldest CLI version that works; every newer one runs. `null`: no floor. */
  readonly minimumVersion: string | null;
  readonly maxInputCharacters?: number;
  /** Every binding says how its CLI takes images (cli/Attachments.ts). */
  readonly imageInput: CliImageInput;
  readonly versionArgv: readonly string[] | null;
  readonly versionEnv: Readonly<Record<string, string>>;

  argv(context: AiAgentContext, step: IAiHarnessServices, options: Readonly<Record<string, unknown>>): string[];

  route(resolved: AiResolvedModel, scratch: string): AiCliLaunch | AiCliRefusal;

  hostEnv(plan: AiHostPlan): Record<string, string>;

  hostArgv(plan: AiHostPlan): string[];

  skillsHome(scratch: string): string;

  skillsArgv(directories: readonly string[]): string[];

  prompt(context: AiAgentContext, limits?: CliReplayLimits, options?: Readonly<Record<string, unknown>>): string | null;

  /**
   * The history `prompt` puts into a new session, so that it is compacted first when it does not fit.
   * null, or no method: the prompt replays none.
   */
  replayRequest?(context: AiAgentContext, limits?: CliReplayLimits, options?: Readonly<Record<string, unknown>>): CliReplayRequest | null;

  /**
   * Opt-in writable stdin: encode the resolved initial prompt once as
   * newline-delimited stdin frames. Every frame must be one line without a
   * line break. Return null, or omit this method, to keep the existing
   * one-shot string stdin path.
   */
  inputFrames?(
    context: AiAgentContext,
    step: IAiHarnessServices,
    prompt: string,
    options: Readonly<Record<string, unknown>>,
  ): readonly string[] | null;

  parse(line: string): AiCliEvent[];

  environment?(): Record<string, string>;

  /** Where the CLI is and the environment it is found in, for a host whose own environment has no PATH. */
  runtime?(): { readonly command: readonly string[] | null; readonly env: Readonly<Record<string, string>> };
}

/** The per-invocation handle shared between the pump and the event loop for opt-in writable stdin. */
export type AiCliPumpInput = {
  readonly frames: readonly string[];
  handle: AiCliInput | null;
};

export type CliHarnessOptions = {
  readonly cwd: string;
  readonly command?: readonly string[] | null;
  readonly env?: Readonly<Record<string, string>> | null;
  readonly options?: Readonly<Record<string, unknown>> | null;
  readonly deadline?: number | null;
  readonly profile?: AiHarnessProfile | null;
  readonly model?: string | null;
  readonly stateDir?: string | null;
  readonly preflight?: (() => Promise<{ readonly code: string; readonly message: string } | null>) | null;
};

/** Why a CLI version is too old to run, or null. A version that cannot be read is too old only when there is a floor. */
export function olderThanMinimum(name: string, version: string, minimum: string | null): string | null {
  if (minimum === null) return null;
  const order = compareVersions(version, minimum);
  return order !== null && order >= 0 ? null : `${name} ${version || "?"} is older than the minimum ${minimum}: update the CLI`;
}

function strings(value: unknown): string[] {
  return Array.isArray(value) ? value.map((t) => String(t)) : [];
}

export class CliHarness extends AiSignalHarness {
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

  routeDescription: string | null = null;

  readonly options: Record<string, unknown>;

  readonly deadline: number | null;

  readonly stateDir: string | null;

  private readonly preflight: CliHarnessOptions["preflight"];

  unrecognised: string[] = [];

  protected host: AiCliHost | null = null;

  private halt: (() => void) | null = null;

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
    this.env = this.baseEnv ?? binding.environment?.() ?? cliEnvironment(null, { names: AMBIENT_LOGIN, source: binding.runtime?.().env });
    this.options = { ...config.options };
    const startedIn = this.options.resumeCwd;
    delete this.options.resumeCwd;
    if (this.options.resume && typeof startedIn === "string" && resolve(startedIn) !== resolve(this.cwd)) {
      delete this.options.resume;
    }
    this.deadline = config.deadline ?? null;
    this.stateDir = config.stateDir ?? null;
    this.preflight = config.preflight ?? null;
  }

  override stop(): void {
    this.halt?.();
  }

  override held(): number {
    return this.host !== null ? this.host.held() : 0;
  }

  protected builtinsFor(_step: IAiHarnessServices): string[] {
    return strings(this.options.tools);
  }

  deadlineFor(context: AiAgentContext, step: IAiHarnessServices): number | null {
    if (this.deadline !== null) {
      return this.deadline;
    }
    const limit = hardSeconds(context);
    if (limit === null) {
      return null;
    }
    return Math.max(0, limit - elapsedSeconds(context, step.clock.now()));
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
    const command = this.command ?? this.binding.runtime?.().command ?? resolveExecutable(this.binding.executable);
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
      scratch = await mkdtemp(join(tmpdir(), "agha-cli-"));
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
        skills = step.toolset.progressive === true ? [] : await writeSkills(context.skills, this.binding.skillsHome(scratch));
      } catch (error) {
        yield failedEnd("cli_skill_invalid", error instanceof Error ? error.message : String(error));
        return;
      }
      yield* this.runCli(context, step, host, command, launch, deadline, this.binding.skillsArgv(skills));
    } finally {
      if (ownScratch) {
        await rm(scratch, { recursive: true, force: true }).catch(() => undefined);
      }
    }
  }

  private async unsupportedVersion(command: readonly string[]): Promise<string | null> {
    const versionArgv = this.binding.versionArgv;
    if (versionArgv === null || this.versionChecked) {
      return null;
    }
    let version = "";
    let read = false;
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
        version = (printed.join(" ") || exit.stderr).trim();
        read = true;
        break;
      }
    }
    if (!read) {
      return `${this.name}'s version could not be read (no answer in 20 s, twice)`;
    }
    const older = olderThanMinimum(this.name, version, this.binding.minimumVersion);
    if (older !== null) return older;
    this.versionChecked = true;
    return null;
  }

  private async route(step: IAiHarnessServices, scratch: string): Promise<AiCliLaunch | AiCliRefusal> {
    if (!isAiRouteResolver(step.generator)) {
      return { code: AiErrorCode.CliRouteUnresolvable, message: "the agent's client cannot say what an address means" };
    }
    const resolved = await step.generator.resolve(String(this.address));
    if (isAiCallError(resolved)) {
      return { code: AiErrorCode.CliRouteUnresolvable, message: resolved.message };
    }
    const launch = this.binding.route(resolved, scratch);
    if (isAiCliRefusal(launch)) return launch;
    return {
      ...launch,
      contextTokens: resolved.capabilities.input.maxTokens,
      maxPromptTokens: resolved.model.maxPromptTokens ?? launch.maxPromptTokens,
    };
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
      const base = this.baseEnv ?? cliEnvironment(null, { names: [...RUNTIME, ...CREDENTIAL_CHAIN], source: { ...process.env, ...this.binding.runtime?.().env } });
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
    let imageDir: string | undefined;
    try {
      const env = { ...baseEnv, ...this.binding.hostEnv(plan) };
      const options = this.stateDir !== null ? { ...this.options, persist: true } : this.options;
      const resolved = await promptContextResolved(context, step.files, this.binding.imageInput !== CliImageInput.None);
      const argv = [
        ...command,
        ...this.binding.argv(resolved, step, options),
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
      const limits = launch === null ? undefined : { contextTokens: launch.contextTokens, maxPromptTokens: launch.maxPromptTokens };
      if (this.binding.imageInput === CliImageInput.File) {
        for (const part of resolved.turn.messages[0]?.content ?? []) {
          if (part.kind !== "file" || part.source.kind !== "bytes") continue;
          const extension = /^image\/(png|jpeg|webp|gif)$/.exec(part.mediaType)?.[1];
          if (!extension) continue;
          imageDir ??= await mkdtemp(join(tmpdir(), "agha-images-"));
          const path = join(imageDir, argv.length + "." + extension);
          await writeFile(path, part.source.data, { mode: 0o600 });
          argv.push("@" + path);
        }
      }
      const replayed = yield* compactedForReplay(resolved, step, this.binding.replayRequest?.(resolved, limits, options) ?? null);
      const prompt = this.binding.prompt(replayed, limits, options);
      const maximum = this.binding.maxInputCharacters;
      if (maximum !== undefined && prompt !== null && prompt.length > maximum) {
        yield failedEnd(AiErrorCode.InvalidInput,
          `${this.name} input exceeds ${maximum} characters even without history. Shorten the current message, inline attachments or instructions.`);
        return;
      }
      const frames =
        prompt !== null && this.binding.inputFrames !== undefined
          ? this.binding.inputFrames(replayed, step, prompt, options)
          : null;
      const streaming: AiCliPumpInput | null = frames !== null ? { frames, handle: null } : null;
      const stop = new AbortController();
      const pump = this.pump(argv, env, prompt, host.inbox, deadline, () => host.held(), stop.signal, resolved, step, streaming ?? undefined);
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
            this.unrecognised = normaliser.unrecognised.map((u: AiCliUnrecognised) => u.line);
            yield* normaliser.finish(item as AiCliExit);
            return;
          }
          if (typeof item === "string") {
            let events: AiCliEvent[];
            try {
              events = this.binding.parse(item);
            } catch (error) {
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
              const older = olderThanMinimum(this.name, seen, this.binding.minimumVersion);
              if (older !== null) {
                yield failedEnd("cli_version_unsupported", older);
                return;
              }
            }
          } else {
            host.stash(item as Parameters<AiCliHost["stash"]>[0]);
          }
          if (streaming !== null && streaming.handle !== null && normaliser.result !== null) {
            // Verified terminal output: close stdin before waiting for the process to exit.
            void streaming.handle.end();
          }
          const [released, ended] = host.release(normaliser);
          yield* released;
          if (ended) {
            return;
          }
        }
      } finally {
        this.halt = null;
        stop.abort();
        await pump;
      }
    } finally {
      try { await host.aclose(); } finally {
        if (imageDir) await rm(imageDir, { recursive: true, force: true });
      }
    }
  }

  protected async pump(
    argv: readonly string[],
    env: Readonly<Record<string, string>>,
    prompt: string | null,
    inbox: AsyncQueue<unknown>,
    deadline: number | null,
    held: () => number,
    signal: AbortSignal,
    _context: AiAgentContext,
    _step: IAiHarnessServices,
    streaming?: AiCliPumpInput,
  ): Promise<void> {
    try {
      const options: RunProcessOptions =
        streaming === undefined
          ? { cwd: this.cwd, env, stdin: prompt, deadline, held, signal }
          : {
              cwd: this.cwd,
              env,
              deadline,
              held,
              signal,
              input: {
                initial: streaming.frames,
                open: (input) => {
                  streaming.handle = input;
                },
              },
            };
      for await (const item of runProcess(argv, options)) {
        inbox.put(item);
      }
    } catch (error) {
      const name = error instanceof Error ? error.name : "Error";
      const message = error instanceof Error ? error.message : String(error);
      inbox.put(aiCliExit(null, `${name}: ${message}`));
    }
  }
}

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
