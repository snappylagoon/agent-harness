import { describe, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import type { AiCaller } from "@agent-harness/core/Caller";
import { OperationRunStatus } from "@agent-harness/core/operations/Run";
import type { AspectId, OperationId } from "@agent-harness/core/operations/Names";
import { EventType } from "@agent-harness/event-bus";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { TERMINAL_TURN_STATES } from "@agent-harness/sessions/records/Turn";
import type { SessionTurnState } from "@agent-harness/sessions/records/Turn";

import type { AllowEntry } from "../support/AllowList";
import { assertJournal, describeFindings } from "../support/JournalVerifier";
import type { Finding } from "../support/JournalVerifier";
import type { GoldenManifest } from "../support/Manifest";
import { collectPluginEvents } from "../support/PluginEvents";
import type { PluginEventCollector } from "../support/PluginEvents";
import { BEDROCK_MODELS, operationsSettings } from "../support/Settings";
import type { OperationsSettings } from "../support/Settings";

/**
 * Shared support of the golden operation tests (plan section 2, G02 to G08): a real host on Bedrock with its own temp folder and libSQL
 * file, bounded waits that name the step when they time out, and the verifier of section 3 behind one call.
 */

/** Whether the live tier runs: the runner sets `LIVE=1`; without it every live test loads and is reported SKIPPED. */
export function isLive(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return env["LIVE"] === "1";
}
export const LIVE = isLive();
export const liveDescribe = describe.skipIf(!LIVE);
export const liveTest = test.skipIf(!LIVE);

/** The time a live test may take (the plan budgets about a minute for each; the rest is Bedrock latency). */
export const GOLDEN_TIMEOUT_MS = 240_000;
const TURN_WAIT_MS = 120_000;
const RUN_WAIT_MS = 60_000;
const POLL_MS = 250;

/** The person of every golden test. */
export const GOLDEN_CALLER: AiCaller = AiCallerSchema.parse({ id: "golden" });

/** The name a golden test gives what it starts: the temp folder, and any process of its own. */
export function goldenName(id: string): string {
  return `${HARNESS_NAME}-golden-${id.toLowerCase()}`;
}

/** The error of a wait that ran out: the text the runner recognises as a stale step. */
export function staleError(step: string, timeoutMs: number): Error {
  return new Error(`STALE: ${step}: not done in ${timeoutMs} ms`);
}

export type PollOptions = { readonly timeoutMs?: number; readonly intervalMs?: number };

/** How many `memory.changed` events of the session the bus holds for the caller (the announcements of memory writes). */
export async function memoryChangeCount(host: IHost, caller: AiCaller, sessionId: string): Promise<number> {
  const { events } = await host.readEvents({ caller, types: [EventType.MemoryChanged], limit: 500 });
  return events.filter((event) => event.data["session_id"] === sessionId).length;
}

/** Probe until it answers with something (not null, undefined or false); past the timeout it throws `STALE: <step>`. No bare sleeps. */
export async function pollUntil<T>(step: string, probe: () => Promise<T | null | undefined | false>, options: PollOptions = {}): Promise<T> {
  const { timeoutMs = RUN_WAIT_MS, intervalMs = POLL_MS } = options;
  const started = Date.now();
  for (;;) {
    const got = await probe();
    if (got !== null && got !== undefined && got !== false) {
      return got;
    }
    if (Date.now() - started > timeoutMs) {
      throw staleError(step, timeoutMs);
    }
    await new Promise((resolve) => setTimeout(resolve, intervalMs));
  }
}

/** The one line a test writes to stderr when it ends: its id, its name, tokens and cost (no model text). */
export function usageLine(id: string, name: string, usage: { readonly tokens: number; readonly costUsd: string; readonly unpricedTurns: number }): string {
  return `golden ${id} ${name}: tokens=${usage.tokens} cost_usd=${usage.costUsd} unpriced_turns=${usage.unpricedTurns}\n`;
}

export type GoldenHostOptions = {
  /** The golden test id (`G02`): it names the temp folder. */
  readonly id: string;
  /** The chat model of the session (default Haiku 4.5, a small Claude on Bedrock). */
  readonly model?: string;
  /** Mount Titan v2 as the embedder (memory tests); off by default. */
  readonly embedder?: boolean;
};

export type GoldenHost = {
  readonly host: IHost;
  readonly caller: AiCaller;
  readonly dir: string;
  readonly plugin: PluginEventCollector;
  /** Close the host and remove the temp folder. Call it in a `finally`. */
  dispose(): Promise<void>;
};

/**
 * A REAL host: its own temp folder and libSQL file, no fixed port, the Bedrock provider (the AWS profile and region come from the
 * environment, credentials are never read here), the agent's own harness and the router, a trace store (the verifier needs it) and the
 * plugin-event collector. The model catalogue is the shipped one, so the decision model key `haiku55` and the prices resolve.
 */
export async function openGoldenHost(options: GoldenHostOptions): Promise<GoldenHost> {
  const dir = mkdtempSync(join(tmpdir(), `${goldenName(options.id)}-`));
  const traces = join(dir, "traces");
  mkdirSync(traces, { recursive: true });
  let host: IHost | null = null;
  try {
    host = await createHost({
      plugins: [
        { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
        { id: "models", module: "@agent-harness/plugin-models/Catalogue" },
        { id: "bedrock", module: "@agent-harness/plugin-providers/Bedrock" },
        { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
        { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
      ] as never,
      agent: { model: options.model ?? BEDROCK_MODELS.Haiku45 },
      embedding: options.embedder === true ? { model: BEDROCK_MODELS.TitanV2 } : "none",
      trace: { directory: traces, flushSeconds: 0 },
      loops: { files: false, recovery: false, turns: false, ...(options.embedder === true ? {} : { embedding: false }) } as never,
    });
  } catch (error) {
    removeFolder(dir);
    throw error;
  }
  const opened = host;
  const plugin = collectPluginEvents(opened.kernel.root as never);
  return {
    host: opened,
    caller: GOLDEN_CALLER,
    dir,
    plugin,
    dispose: async () => {
      try {
        plugin.dispose();
        await opened.dispose();
      } finally {
        removeFolder(dir);
      }
    },
  };
}

function removeFolder(dir: string): void {
  try {
    rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  } catch {
    // a file the OS still holds is a temp file: left for it
  }
}

/** Set the operations of a session type: the aspects named (the settings of plan section 2, G01 scene 1) or settings written by hand. */
export async function configureSessionType(
  golden: Pick<GoldenHost, "host" | "caller">,
  operations: readonly AspectId[] | OperationsSettings,
  code = "chat",
): Promise<void> {
  const settings = Array.isArray(operations) ? operationsSettings(operations as readonly AspectId[]) : operations;
  await golden.host.updateSessionTypeSettings({ caller: golden.caller, code, config: { operations: settings } as never });
}

export type AskResult = { readonly sessionId: string; readonly turnId: string; readonly state: SessionTurnState };

/** One message, and wait (bounded) until the turn has ended. A turn that does not end throws `STALE: <step>`. */
export async function ask(golden: Pick<GoldenHost, "host" | "caller">, sessionId: string, message: string, options: PollOptions = {}): Promise<AskResult> {
  const { host, caller } = golden;
  const started = await host.startTurn({ caller, sessionId, message });
  const turnId = started.turn?.id;
  if (turnId === undefined) {
    throw new Error("the message was queued, not run: a golden test asks one thing at a time");
  }
  const state = await pollUntil(
    `turn ${turnId} of ${sessionId} ends`,
    async () => {
      const got = await host.getTurn({ caller, sessionId, turnId });
      return TERMINAL_TURN_STATES.includes(got.turn.state) ? got.turn.state : null;
    },
    { timeoutMs: TURN_WAIT_MS, ...options },
  );
  return { sessionId, turnId, state };
}

/** The runs of one operation, once there is at least `min` of them (the runs after a turn land later than the turn); bounded. */
export async function settleRuns(
  golden: Pick<GoldenHost, "host" | "caller">,
  sessionId: string,
  operation: OperationId,
  options: PollOptions & { readonly min?: number } = {},
): Promise<Awaited<ReturnType<IHost["listOperationRuns"]>>["items"]> {
  const { min = 1, ...poll } = options;
  const { host, caller } = golden;
  return await pollUntil(
    `${operation} run of ${sessionId} is stored`,
    async () => {
      const { items } = await host.listOperationRuns({ caller, sessionId, operation });
      // every stored status is an end state: a run is written once, when it has ended
      return items.length >= min && items.every((run) => Object.values(OperationRunStatus).includes(run.status)) ? items : null;
    },
    poll,
  );
}

/** The journal verifier of plan section 3 over these sessions: throws the findings printed; returns the warnings. */
export async function verify(
  golden: Pick<GoldenHost, "host" | "caller" | "plugin">,
  sessionIds: readonly string[],
  manifest: GoldenManifest,
  allow: readonly AllowEntry[] = [],
): Promise<readonly Finding[]> {
  const warnings = await assertJournal({ host: golden.host, caller: golden.caller, sessionIds, plugin: golden.plugin, manifest, allow });
  if (warnings.length > 0) {
    process.stderr.write(`golden ${manifest.id} warnings:\n${describeFindings(warnings)}\n`);
  }
  return warnings;
}

/** Write the one-line usage of these sessions to stderr. */
export async function logUsage(golden: Pick<GoldenHost, "host" | "caller">, manifest: Pick<GoldenManifest, "id">, name: string, sessionIds: readonly string[]): Promise<void> {
  let tokens = 0;
  let cost = 0;
  let unpriced = 0;
  for (const sessionId of sessionIds) {
    const usage = await golden.host.sessionUsage({ caller: golden.caller, sessionId });
    tokens += usage.tokens;
    cost += Number(usage.costUsd);
    unpriced += usage.unpricedTurns;
  }
  process.stderr.write(usageLine(manifest.id, name, { tokens, costUsd: cost.toFixed(6), unpricedTurns: unpriced }));
}

/** Open a host, run the body, and always dispose (the body's error wins). */
export async function withGoldenHost<T>(options: GoldenHostOptions, body: (golden: GoldenHost) => Promise<T>): Promise<T> {
  const golden = await openGoldenHost(options);
  try {
    return await body(golden);
  } finally {
    await golden.dispose();
  }
}
