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


export function isLive(env: Readonly<Record<string, string | undefined>> = process.env): boolean {
  return env["LIVE"] === "1";
}
export const LIVE = isLive();
export const liveDescribe = describe.skipIf(!LIVE);
export const liveTest = test.skipIf(!LIVE);

export const GOLDEN_TIMEOUT_MS = 240_000;
const TURN_WAIT_MS = 120_000;
const RUN_WAIT_MS = 60_000;
const POLL_MS = 250;

export const GOLDEN_CALLER: AiCaller = AiCallerSchema.parse({ id: "golden" });

export function goldenName(id: string): string {
  return `${HARNESS_NAME}-golden-${id.toLowerCase()}`;
}

export function staleError(step: string, timeoutMs: number): Error {
  return new Error(`STALE: ${step}: not done in ${timeoutMs} ms`);
}

export type PollOptions = { readonly timeoutMs?: number; readonly intervalMs?: number };

export async function memoryChangeCount(host: IHost, caller: AiCaller, sessionId: string): Promise<number> {
  const { events } = await host.readEvents({ caller, types: [EventType.MemoryChanged], limit: 500 });
  return events.filter((event) => event.data["session_id"] === sessionId).length;
}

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

export function usageLine(id: string, name: string, usage: { readonly tokens: number; readonly costUsd: string; readonly unpricedTurns: number }): string {
  return `golden ${id} ${name}: tokens=${usage.tokens} cost_usd=${usage.costUsd} unpriced_turns=${usage.unpricedTurns}\n`;
}

export type GoldenHostOptions = {
  readonly id: string;
  readonly model?: string;
  readonly embedder?: boolean;
};

export type GoldenHost = {
  readonly host: IHost;
  readonly caller: AiCaller;
  readonly dir: string;
  readonly plugin: PluginEventCollector;
  dispose(): Promise<void>;
};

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
  }
}

export async function configureSessionType(
  golden: Pick<GoldenHost, "host" | "caller">,
  operations: readonly AspectId[] | OperationsSettings,
  code = "chat",
): Promise<void> {
  const settings = Array.isArray(operations) ? operationsSettings(operations as readonly AspectId[]) : operations;
  await golden.host.updateSessionTypeSettings({ caller: golden.caller, code, config: { operations: settings } as never });
}

export type AskResult = { readonly sessionId: string; readonly turnId: string; readonly state: SessionTurnState };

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
      return items.length >= min && items.every((run) => Object.values(OperationRunStatus).includes(run.status)) ? items : null;
    },
    poll,
  );
}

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

export async function withGoldenHost<T>(options: GoldenHostOptions, body: (golden: GoldenHost) => Promise<T>): Promise<T> {
  const golden = await openGoldenHost(options);
  try {
    return await body(golden);
  } finally {
    await golden.dispose();
  }
}
