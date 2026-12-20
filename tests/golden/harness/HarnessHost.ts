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


export const LIVE = process.env["LIVE"] === "1";
export const liveSuite = LIVE ? describe : describe.skip;

if (LIVE) {
  process.env["AWS_PROFILE"] ??= "root-dev";
  process.env["AWS_REGION"] ??= "eu-west-1";
}

export const LIVE_MODEL = "bedrock-eu:eu.anthropic.claude-haiku-4-5-20251001-v1:0";
export const GOLDEN_CALLER: AiCaller = AiCallerSchema.parse({ id: "golden" });
export const LIVE_TEST_MS = 300_000;


export class StaleError extends Error {
  constructor(
    readonly step: string,
    readonly waitedMs: number,
  ) {
    super(`STALE: ${step} (no result after ${waitedMs} ms)`);
    this.name = "StaleError";
  }
}

export function staleLine(step: string): string {
  return `STALE: ${step}`;
}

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


export const GATED_TOOL = "run_report";

export class JobGate {
  private readonly gate = Promise.withResolvers<string>();
  runs = 0;
  aborted = false;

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


export type HarnessOptions = {
  readonly id: string;
  readonly instructions?: string;
  readonly agents?: Readonly<Record<string, string>>;
  readonly hooks?: HostOptions["hooks"];
  readonly gatedForeground?: boolean;
  readonly gatedTool?: boolean;
  readonly runQueuedTurns?: boolean;
  readonly pollSeconds?: number;
  readonly tools?: HostAgent["tools"];
  readonly files?: Readonly<Record<string, string>>;
  readonly boxRoot?: string;
  readonly builtinTools?: readonly string[];
  readonly terminals?: boolean;
};

export type ApprovalRecord = { readonly tool: string; readonly input: Readonly<Record<string, unknown>>; readonly raisedSessionId: string | undefined };
export type TraceEvent = { readonly turnId: string; readonly e: Readonly<Record<string, unknown>> };

export type Harness = {
  readonly host: IHost;
  readonly caller: AiCaller;
  readonly dir: string;
  readonly box: string;
  readonly gate: JobGate;
  readonly approvals: ApprovalRecord[];
  newSession(): Promise<string>;
  autoAnswer(sessionId: string, approve?: (ask: Ask) => boolean): () => void;
  settle(sessionIds: readonly string[], manifest: GoldenManifest, allow?: readonly AllowEntry[]): Promise<void>;
  events(sessionId: string): Promise<readonly TraceEvent[]>;
  dispose(): Promise<void>;
};

export const kindOf = (event: TraceEvent): string => String(event.e["kind"]);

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

export async function settleDelegations(h: Harness, sessionIds: readonly string[], manifest: GoldenManifest): Promise<void> {
  const allow: AllowEntry[] = [];
  for (const session of sessionIds) {
    if ((await h.events(session)).some((event) => kindOf(event) === AiAgentEventKind.ControlRejected)) {
      allow.push({ kind: AiAgentEventKind.ControlRejected, session, reason: "a delegation's result reached the lead's turn as it ended: the steer is not applied and becomes the next turn" });
    }
  }
  await h.settle(sessionIds, manifest, allow);
}

export const libsqlUrl = (dir: string): string => `libsql:${dir.replaceAll("\\", "/")}/golden.db`;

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
    { id: "builtin", module: "@agent-harness/plugin-tools/Builtin", options: { ...(options.terminals === true ? {} : { root: box }), tools: [...(options.builtinTools ?? ["file_read", "file_write"])] } },
  ];
  if (options.gatedTool === true) {
    modules["held:golden_tools"] = { default: gatedToolPlugin(gate, options.gatedForeground !== true) };
    rows.push({ id: "golden-tools", module: "held:golden_tools" });
  }
  const cleanDir = (): void => {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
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

export async function withHarness<T>(options: HarnessOptions, body: (harness: Harness) => Promise<T>): Promise<T> {
  const harness = await openHarness(options);
  try {
    return await body(harness);
  } finally {
    await harness.dispose();
  }
}
