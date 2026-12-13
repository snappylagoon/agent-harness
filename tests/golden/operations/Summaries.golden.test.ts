import { goldenLabel } from "../support/Titles";
import { afterAll, expect } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiAgentEventKind } from "@agent-harness/agent/events/Kinds";
import { AiRole, aiMessageText } from "@agent-harness/core/Messages";
import { OPERATIONS } from "@agent-harness/core/operations/Names";
import { OperationDecidedBy, OperationRunStatus, OperationSkipReason } from "@agent-harness/core/operations/Run";
import { createHost } from "@agent-harness/host";
import { AiTurnOutcome } from "@agent-harness/agent/records/Outcome";
import { SessionTurnState } from "@agent-harness/sessions/records/Turn";

import { defineManifest } from "../support/Manifest";
import { collectPluginEvents } from "../support/PluginEvents";
import { BEDROCK_MODELS, aspect } from "../support/Settings";
import { GOLDEN_CALLER, GOLDEN_TIMEOUT_MS, ask, configureSessionType, goldenName, liveDescribe, liveTest, logUsage, settleRuns, verify } from "./Support";
import type { GoldenHost } from "./Support";

// G06a and G06b (plan section 2), with G24 (the summary survives a reboot over the same libSQL file).
// G06a: three short turns, a manual compact (run by hand: deterministic, not driven by the output length), then the checks of the
// summary row and the run (the PreCompact hook belongs to the in-turn Summarize node, not to a manual compact), a next turn that still has the early codeword, and a reboot.
const SESSION_SUMMARY = OPERATIONS["summaries.session"].id;
const TURN_SUMMARY = OPERATIONS["summaries.turn"].id;
const TURNS_BEFORE_COMPACT = 3;

const turnEnded = (min: number) => ({ kind: AiAgentEventKind.TurnEnded, min, where: { field: "state", value: AiTurnOutcome.Completed } }) as const;

/** G06a: the three turns before the compact. A person's run has no attempt and no event of its own, so the journal is verified before it. */
export const manifest = defineManifest({ id: "G06a", tier: "live", cost: "cents", events: [turnEnded(TURNS_BEFORE_COMPACT)] });

const turnManifest = (status: "ok" | "skipped") =>
  defineManifest({
    id: "G06b",
    tier: "live",
    cost: "cents",
    events: [turnEnded(1)],
    runs: [{ operation: TURN_SUMMARY, status, ...(status === "skipped" ? { skipReason: OperationSkipReason.NotNeeded } : {}), min: 1 }],
  });

/** G06b: the turn summary completes. */
export const manifestTurn = turnManifest(OperationRunStatus.Ok);
const manifestTurnSkipped = turnManifest(OperationRunStatus.Skipped);
export const manifests = [manifest, manifestTurn] as const;

const dirs: string[] = [];
const open: GoldenHost[] = [];

afterAll(async () => {
  for (const golden of open) {
    await golden.dispose().catch(() => undefined);
  }
  for (const dir of dirs) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
      // a file the OS still holds is a temp file
    }
  }
});

/** A real host on Bedrock over the libSQL file of `dir`: opened again over the same `dir`, it is a reboot. The folder is removed at the end of the file. */
async function openOver(dir: string): Promise<GoldenHost> {
  mkdirSync(join(dir, "traces"), { recursive: true });
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "models", module: "@agent-harness/plugin-models/Catalogue" },
      { id: "bedrock", module: "@agent-harness/plugin-providers/Bedrock" },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    agent: { model: BEDROCK_MODELS.Haiku45 },
    embedding: "none",
    trace: { directory: join(dir, "traces"), flushSeconds: 0 },
    loops: { files: false, recovery: false, turns: false, embedding: false } as never,
  });
  const plugin = collectPluginEvents(host.kernel.root as never);
  const golden: GoldenHost = {
    host,
    caller: GOLDEN_CALLER,
    dir,
    plugin,
    dispose: async () => {
      plugin.dispose();
      await host.dispose();
    },
  };
  open.push(golden);
  return golden;
}

function newDir(id: string): string {
  const dir = mkdtempSync(join(tmpdir(), `${goldenName(id)}-`));
  dirs.push(dir);
  return dir;
}

/** The text of what the assistant said in the last turn of the session. */
async function lastAnswer(golden: GoldenHost, sessionId: string): Promise<string> {
  const { items } = await golden.host.getTranscript({ caller: golden.caller, sessionId, limit: 200 });
  const last = items[items.length - 1];
  return (last?.messages ?? [])
    .map((stored) => stored.message)
    .filter((message) => message.role === AiRole.ASSISTANT)
    .map((message) => aiMessageText(message))
    .join("\n");
}

liveDescribe(`${goldenLabel("G06a")}; ${goldenLabel("G06b")}`, () => {
  liveTest(
    "G06a a manual compact writes the summary, the next turn still has the early fact, and a reboot keeps it (G24)",
    async () => {
      const nonce = `zq${randomBytes(4).toString("hex")}`;
      const dir = newDir(manifest.id);
      const first = await openOver(dir);
      await configureSessionType(first, { summaries: aspect.summaries() });
      const { session } = await first.host.createSession({ caller: first.caller });
      const messages = [`My codeword is ${nonce}. Just say OK.`, "Name one colour in one word.", "Name one animal in one word."];
      for (const message of messages) {
        expect((await ask(first, session.id, message)).state).toBe(SessionTurnState.FinalAnswer);
      }
      await verify(first, [session.id], manifest);

      const { run, result } = await first.host.runSessionOperation({ caller: first.caller, sessionId: session.id, operation: SESSION_SUMMARY });
      expect(run.status).toBe(OperationRunStatus.Ok);
      expect(run.decidedBy).toBe(OperationDecidedBy.Person);
      expect(result).toBeDefined();
      const { items: revisions } = await first.host.listSummaries({ caller: first.caller, sessionId: session.id });
      expect(revisions).toHaveLength(1);

      const next = await ask(first, session.id, "What is my codeword?");
      expect(next.state).toBe(SessionTurnState.FinalAnswer);
      expect(await lastAnswer(first, session.id)).toContain(nonce);

      // G24: dispose the host, open a new one over the same folder
      await first.dispose();
      open.splice(open.indexOf(first), 1);
      const second = await openOver(dir);
      const { items: after } = await second.host.listSummaries({ caller: second.caller, sessionId: session.id });
      expect(after.map((row) => row.revision)).toEqual(revisions.map((row) => row.revision));
      const again = await ask(second, session.id, "Repeat my codeword.");
      expect(again.state).toBe(SessionTurnState.FinalAnswer);
      expect(await lastAnswer(second, session.id)).toContain(nonce);
      await logUsage(second, manifest, "compact and reboot", [session.id]);
    },
    GOLDEN_TIMEOUT_MS * 2,
  );

  liveTest(
    "G06b one longer turn: the turn summary is ok, or skipped as not needed",
    async () => {
      const golden = await openOver(newDir(manifestTurn.id));
      await configureSessionType(golden, { summaries: { ...aspect.summaries(), operations: { turn: { enabled: true } } } });
      const { session } = await golden.host.createSession({ caller: golden.caller });
      const turn = await ask(golden, session.id, "Explain in about three hundred words how a bicycle stays upright while it moves.");
      expect(turn.state).toBe(SessionTurnState.FinalAnswer);
      const [run] = await settleRuns(golden, session.id, TURN_SUMMARY);
      expect([OperationRunStatus.Ok, OperationRunStatus.Skipped]).toContain(run?.status as never);
      if (run?.status === OperationRunStatus.Skipped) {
        expect(run.skipReason).toBe(OperationSkipReason.NotNeeded);
      }
      await verify(golden, [session.id], run?.status === OperationRunStatus.Skipped ? manifestTurnSkipped : manifestTurn);
      await logUsage(golden, manifestTurn, "turn summary", [session.id]);
    },
    GOLDEN_TIMEOUT_MS,
  );
});
