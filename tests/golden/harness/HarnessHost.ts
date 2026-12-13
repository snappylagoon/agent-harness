import { answerAsk, pendingAsks } from "../support/Asks";
import { describe } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { z } from "zod";

import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { AiToolAccess } from "@agent-harness/agent/tools/Contract";
import { LocalRuntime, tool } from "@agent-harness/agent/tools/Local";
import { AiCallerSchema, parseAgentYaml } from "@agent-harness/core";
import type { AiCaller } from "@agent-harness/core/Caller";
import { createHost } from "@agent-harness/host";
import type { HostAgent, HostOptions, IHost } from "@agent-harness/host";
import { definePlugin } from "@agent-harness/kernel";
import { registerRuntime } from "@agent-harness/plugin-tools/Runtime";
import type { Ask } from "../support/Asks";

import type { AllowEntry } from "../support/AllowList";
import { assertJournal } from "../support/JournalVerifier";
import type { GoldenManifest } from "../support/Manifest";

/**
 * The shared helper of the harness-behaviour golden tests (G20 to G23): an in-process host on Bedrock with its own temp folder, its own
 * libSQL file, a trace store (the verifier needs one) and its own session, no fixed port. Nothing here touches the person's app data.
 */

/** Live tests load everywhere and run only with `LIVE=1`: otherwise they are reported as skipped. */
export const LIVE = process.env["LIVE"] === "1";
export const liveSuite = LIVE ? describe : describe.skip;

if (LIVE) {
  process.env["AWS_PROFILE"] ??= "root-dev";
  process.env["AWS_REGION"] ??= "eu-west-1";
}

/** The model of the live tests: the Claude Haiku class on Bedrock, as `tests/bdd` uses. */
export const LIVE_MODEL = "bedrock-eu:eu.anthropic.claude-haiku-4-5-20251001-v1:0";
export const GOLDEN_CALLER: AiCaller = AiCallerSchema.parse({ id: "golden" });
/** Bun's per-test limit for one live test, in ms. */
export const LIVE_TEST_MS = 300_000;

// ── never an unbounded wait ─────────────────────────────────────────────────────

export class StaleError extends Error {
  constructor(
    readonly step: string,
    readonly waitedMs: number,
  ) {
    super(`STALE: ${step} (no result after ${waitedMs} ms)`);
    this.name = "StaleError";
  }
}

/** What a stale wait prints: a line a person or a log reader greps for. */
export function staleLine(step: string): string {
  return `STALE: ${step}`;
}

/** `work`, or a `StaleError` (printed as `STALE: <step>`) when it has not ended in `timeoutMs`. */
export async function bounded<T>(step: string, timeoutMs: number, work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stale = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      console.error(staleLine(step));
      reject(new StaleError(step, timeoutMs));
    }, timeoutMs);
  });
  try {
    return await Promise.race([work, stale]);
  } finally {
    clearTimeout(timer);
  }
}

/** Poll `probe` until it returns a value (not undefined), every `intervalMs`, for at most `timeoutMs`; then `STALE: <step>` and a throw. */
export async function waitFor<T>(step: string, probe: () => Promise<T | undefined> | T | undefined, timeoutMs = 120_000, intervalMs = 200): Promise<T> {
  const until = Date.now() + timeoutMs;
  for (;;) {
    const found = await probe();
    if (found !== undefined) {
      return found;
    }
    if (Date.now() >= until) {
      console.error(staleLine(step));
      throw new StaleError(step, timeoutMs);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

// ── the slow tool every hold-open test uses ─────────────────────────────────────

/** The name of the background tool the host serves: its work ends when the test releases it (no timing races). */
export const GATED_TOOL = "run_report";

/** The work of `GATED_TOOL`: waits for `release`, rejects when the job is aborted. */
export class JobGate {
  private readonly gate = Promise.withResolvers<string>();
  runs = 0;
  aborted = false;

  /** Let the work end with `output`. */
  release(output = "report: 42 rows"): void {
    this.gate.resolve(output);
  }

  async work(signal: AbortSignal): Promise<string> {
    this.runs += 1;
    const aborted = new Promise<never>((_, reject) => {
      signal.addEventListener("abort", () => {
        this.aborted = true;
        reject(new Error("aborted"));
      });
    });
    return await Promise.race([this.gate.promise, aborted]);
  }
}

function gatedToolPlugin(gate: JobGate, background: boolean) {
  return definePlugin({
    name: "golden-tools",
    inject: ["tools"],
    async apply(ctx) {
      const declared = tool({
        name: GATED_TOOL,
        description: "Builds the report. It takes a long time, so it runs in the background and returns a job handle.",
        input: z.object({}),
        access: AiToolAccess.Read,
        background,
        run: async (_input, { signal }) => await gate.work(signal),
      });
      await registerRuntime(ctx, LocalRuntime.of(declared));
    },
  });
}

// ── the host ────────────────────────────────────────────────────────────────────

export type HarnessOptions = {
  /** Test id (`G20`): part of the temp folder name, so a leftover is traceable. */
  readonly id: string;
  /** The lead agent's instructions. */
  readonly instructions?: string;
  /** Catalog agents (yaml text by id): each is offered to the lead as `agent_<id>`. */
  readonly agents?: Readonly<Record<string, string>>;
  /** A hook dispatcher you built, or hooks to register on a new one (`createHost({ hooks })`). */
  readonly hooks?: HostOptions["hooks"];
  /** With `gatedTool`: the tool runs inside the turn (the turn waits for the gate) instead of in the background. */
  readonly gatedForeground?: boolean;
  /** Serve the gated tool. */
  readonly gatedTool?: boolean;
  /** Start the host with its turn loop on: a turn queued for a person's end of a job (a continuation) is run by it. */
  readonly runQueuedTurns?: boolean;
  /** How often a running turn looks for a cancel or a steer (the host's `polling.cancelSeconds`; default 2 s). */
  readonly pollSeconds?: number;
  /** Registry tool ids of the lead (default: all mounted). */
  readonly tools?: HostAgent["tools"];
  /** Files to plant in the working folder (`box`), by relative path. */
  readonly files?: Readonly<Record<string, string>>;
  /** Use this existing folder as the working folder (`box`) instead of a new empty one; the test owns it and removes it. */
  readonly boxRoot?: string;
  /** The built-in tools to serve (default: read_file, write_file, list_files). */
  readonly builtinTools?: readonly string[];
  /** Run terminals (the real pty driver): the built-in tools row then has no fixed `root`, so the host gives it the session hooks and the terminal port; files go to each session's own folder. */
  readonly terminals?: boolean;
};

export type ApprovalRecord = { readonly tool: string; readonly input: Readonly<Record<string, unknown>>; readonly raisedSessionId: string | undefined };
export type TraceEvent = { readonly turnId: string; readonly e: Readonly<Record<string, unknown>> };

export type Harness = {
  readonly host: IHost;
  readonly caller: AiCaller;
  readonly dir: string;
  /** The working folder of the file tools. */
  readonly box: string;
  readonly gate: JobGate;
  /** Every ask the auto-answer approved or declined, in order. */
  readonly approvals: ApprovalRecord[];
  newSession(): Promise<string>;
  /** Answer every approval raised at `sessionId` (or below it) until the returned stop function is called. Recorded in `approvals`. */
  autoAnswer(sessionId: string, approve?: (ask: Ask) => boolean): () => void;
  /** The journal verifier over `sessionIds` against `manifest` (throws the findings). */
  settle(sessionIds: readonly string[], manifest: GoldenManifest, allow?: readonly AllowEntry[]): Promise<void>;
  /** The events of a session's stored trace, turn by turn in order. */
  events(sessionId: string): Promise<readonly TraceEvent[]>;
  dispose(): Promise<void>;
};

export const kindOf = (event: TraceEvent): string => String(event.e["kind"]);

/**
 * After a lead turn that delegates (started with `host.startTurn`: `generate` leaves a queued job-result turn to its caller and runs nothing):
 * wait for `expected` jobs to exist and all to be delivered to the lead, then for the lead to be idle (every turn ended).
 */
export async function waitDelegationsSettled(h: Harness, sessionId: string, expected: number, label: string, timeoutMs: number, onState?: (state: string) => void): Promise<void> {
  await waitFor(`${label} jobs delivered`, async () => {
    const jobs = await h.host.listJobs({ caller: h.caller, sessionId });
    onState?.(`jobs ${jobs.length}, delivered ${jobs.filter((job) => job.delivery !== null).length}`);
    return jobs.length >= expected && jobs.every((job) => job.delivery !== null) ? true : undefined;
  }, timeoutMs, 1_000);
  await waitFor(`${label} lead idle`, async () => {
    const turns = (await h.host.listTurns({ caller: h.caller, sessionId })).items.length;
    const ended = (await h.events(sessionId)).filter((event) => kindOf(event) === AiAgentEventKind.TurnEnded).length;
    onState?.(`turns ${turns}, ended ${ended}`);
    return ended === turns ? true : undefined;
  }, timeoutMs, 1_000);
}

/**
 * The journal verifier over a lead and its children. A delegation's result can reach the lead's turn while it is ending: the steer is then
 * not applied (`control.rejected`) and becomes the next turn. That race is by design, so a session that shows it is allowed; one that does not, is not.
 */
export async function settleDelegations(h: Harness, sessionIds: readonly string[], manifest: GoldenManifest): Promise<void> {
  const allow: AllowEntry[] = [];
  for (const session of sessionIds) {
    if ((await h.events(session)).some((event) => kindOf(event) === AiAgentEventKind.ControlRejected)) {
      allow.push({ kind: AiAgentEventKind.ControlRejected, session, reason: "a delegation's result reached the lead's turn as it ended: the steer is not applied and becomes the next turn" });
    }
  }
  await h.settle(sessionIds, manifest, allow);
}

/** The `libsql:` URL of the database file in a folder (forward slashes on every platform). */
export const libsqlUrl = (dir: string): string => `libsql:${dir.replaceAll("\\", "/")}/golden.db`;

/** Open a host for one test. Always `await harness.dispose()` in a `finally` (it removes the temp folder). */
export async function openHarness(options: HarnessOptions): Promise<Harness> {
  const dir = mkdtempSync(join(tmpdir(), `${HARNESS_NAME}-golden-${options.id.toLowerCase()}-`));
  const box = options.boxRoot ?? join(dir, "box");
  mkdirSync(box, { recursive: true });
  for (const [path, text] of Object.entries(options.files ?? {})) {
    writeFileSync(join(box, path), text);
  }
  const gate = new JobGate();
  const modules: Record<string, object> = {};
  const rows: Record<string, unknown>[] = [
    { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: libsqlUrl(dir) } },
    { id: "models", module: "@agent-harness/plugin-models/Catalogue" },
    { id: "bedrock", module: "@agent-harness/plugin-providers/Bedrock" },
    { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
    { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    { id: "builtin", module: "@agent-harness/plugin-tools/Builtin", options: { ...(options.terminals === true ? {} : { root: box }), tools: [...(options.builtinTools ?? ["read_file", "write_file", "list_files"])] } },
  ];
  if (options.gatedTool === true) {
    modules["held:golden_tools"] = { default: gatedToolPlugin(gate, options.gatedForeground !== true) };
    rows.push({ id: "golden-tools", module: "held:golden_tools" });
  }
  const cleanDir = (): void => {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds is a temp file: left for it
    }
  };
  let host: IHost;
  try {
    host = await createHost({
      plugins: rows as never,
      modules,
      agent: { model: LIVE_MODEL, ...(options.instructions === undefined ? {} : { instructions: options.instructions }), ...(options.tools === undefined ? {} : { tools: options.tools }) },
      ...(options.agents === undefined ? {} : { catalogDelegates: true }),
      trace: { directory: join(dir, "traces") },
      ...(options.hooks === undefined ? {} : { hooks: options.hooks }),
      embedding: "none",
      ...(options.terminals === true ? { terminals: { enabled: true }, workspaces: join(dir, "ws") } : {}),
      ...(options.pollSeconds === undefined ? {} : { polling: { cancelSeconds: options.pollSeconds } }),
      loops: { embedding: false, files: false, recovery: false, turns: options.runQueuedTurns === true } as never,
    });
    if (options.runQueuedTurns === true) {
      await host.start();
    }
  } catch (error) {
    cleanDir();
    throw error;
  }
  for (const [id, yaml] of Object.entries(options.agents ?? {})) {
    const parsed = parseAgentYaml(yaml);
    if (!parsed.ok) {
      throw new Error(`agent ${id}: ${JSON.stringify(parsed.errors)}`);
    }
    host.kernel.root.agents.register(
      id,
      { definition: parsed.definition, revision: parsed.revision, origin: "user", canEdit: true, path: `${id}.agent.yaml`, requires: { skills: [], mcp: [], tools: [] } },
      host.kernel.root,
    );
  }
  const caller = GOLDEN_CALLER;
  const approvals: ApprovalRecord[] = [];
  const stops: (() => void)[] = [];
  return {
    host,
    caller,
    dir,
    box,
    gate,
    approvals,
    async newSession() {
      return (await host.createSession({ caller })).session.id;
    },
    autoAnswer(sessionId, approve = () => true) {
      let stopped = false;
      void (async () => {
        while (!stopped) {
          try {
            for (const ask of await pendingAsks(host, caller, sessionId)) {
              const yes = approve(ask);
              approvals.push({ tool: ask.tool, input: ask.input, raisedSessionId: ask.raisedSessionId });
              await answerAsk(host, caller, sessionId, ask, { approved: yes, duration: "once", reason: yes ? "golden: approved" : "golden: declined" });
            }
          } catch {
            // an ask another poll answered, or a host that is closing: the next round looks again
          }
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
      })();
      const stop = (): void => {
        stopped = true;
      };
      stops.push(stop);
      return stop;
    },
    async settle(sessionIds, manifest, allow = []) {
      await assertJournal({ host, caller, sessionIds, manifest, allow, timeoutMs: 60_000 });
    },
    async events(sessionId) {
      const out: TraceEvent[] = [];
      for (const turn of (await host.listTurns({ caller, sessionId })).items) {
        for await (const line of host.streamTurnTrace({ caller, sessionId, turnId: turn.id, includeDeltas: false })) {
          out.push({ turnId: turn.id, e: line.e });
        }
      }
      return out;
    },
    async dispose() {
      for (const stop of stops.splice(0)) {
        stop();
      }
      try {
        await host.dispose();
      } finally {
        cleanDir();
      }
    },
  };
}

/** Open a harness, run `body`, and always dispose it. */
export async function withHarness<T>(options: HarnessOptions, body: (harness: Harness) => Promise<T>): Promise<T> {
  const harness = await openHarness(options);
  try {
    return await body(harness);
  } finally {
    await harness.dispose();
  }
}
