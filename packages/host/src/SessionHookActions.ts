import { spawn } from "node:child_process";
import { mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute } from "node:path";

import { HookEvent, type HookDispatcher, type HookEventName, type HookPayload } from "@agent-harness/agent";
import { newId } from "@agent-harness/core";
import { killProcessTree } from "@agent-harness/core/ProcessTree";
import { EventType, type Bus } from "@agent-harness/event-bus";
import { NotificationKind, SESSION_HOOK_NOTICES, type SessionHookNotice } from "@agent-harness/protocol/NotificationKinds";
import { SessionHookScriptSchema } from "@agent-harness/protocol";

type Script = { executable: string; args: string[] };
type Scripts = Partial<Record<SessionHookNotice, Script>>;
const RunStatus = { Running: "running", Completed: "completed", Failed: "failed", TimedOut: "timed_out" } as const;
type RunStatus = (typeof RunStatus)[keyof typeof RunStatus];
type LastRun = { status: RunStatus; at: string };
const SCRIPT_MS = 15_000;

const LIFECYCLE = [
  [HookEvent.SessionStart, NotificationKind.SessionStarted],
  [HookEvent.SessionEnd, NotificationKind.SessionClosed],
  [HookEvent.SubagentStart, NotificationKind.SubagentStarted],
  [HookEvent.SubagentQuestion, NotificationKind.SubagentQuestion],
  [HookEvent.SubagentEnd, NotificationKind.SubagentFinished],
] as const;

function validScript(script: Script): boolean {
  return isAbsolute(script.executable) && [script.executable, ...script.args].every((arg) => !arg.includes("\0"));
}

function loadScripts(file: string | undefined): Scripts | null {
  if (file === undefined) return null;
  try {
    const raw: unknown = JSON.parse(readFileSync(file, "utf8"));
    if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
    const scripts: Scripts = {};
    for (const kind of SESSION_HOOK_NOTICES) {
      if (!Object.hasOwn(raw, kind)) continue;
      const parsed = SessionHookScriptSchema.safeParse((raw as Record<string, unknown>)[kind]);
      if (parsed.success && validScript(parsed.data)) scripts[kind] = parsed.data;
      else return null;
    }
    return scripts;
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return {};
    return null;
  }
}

function invokeScript(script: Script, cwd: string, input: object, signal: AbortSignal): Promise<RunStatus> {
  if (signal.aborted) return Promise.resolve(RunStatus.TimedOut);
  const child = spawn(script.executable, script.args, {
    cwd,
    env: { PATH: process.env.PATH, SystemRoot: process.env.SystemRoot, TEMP: process.env.TEMP, TMP: process.env.TMP },
    stdio: ["pipe", "ignore", "ignore"],
    windowsHide: true,
    detached: process.platform !== "win32",
  });
  return new Promise((resolve) => {
    const finish = (status: RunStatus): void => {
      signal.removeEventListener("abort", stop);
      resolve(status);
    };
    const stop = (): void => {
      if (child.pid !== undefined) void killProcessTree(child.pid);
      finish(RunStatus.TimedOut);
    };
    child.once("error", () => finish(RunStatus.Failed));
    child.once("exit", (code) => finish(code === 0 ? RunStatus.Completed : RunStatus.Failed));
    child.stdin.on("error", () => undefined);
    signal.addEventListener("abort", stop, { once: true });
    if (signal.aborted) stop();
    else child.stdin.end(JSON.stringify(input));
  });
}

export class SessionHookActions {
  private readonly scripts: Scripts | null;
  private readonly savedAt = new Map<SessionHookNotice, number>();
  private readonly runs = new Map<SessionHookNotice, LastRun>();
  private readonly closing = new AbortController();
  private readonly unregister: (() => void)[] = [];

  constructor(
    private readonly file: string | undefined,
    dispatcher: HookDispatcher,
    private readonly bus: () => Promise<Bus>,
    private readonly tenant: () => string,
  ) {
    this.scripts = loadScripts(file);
    for (const [event, kind] of LIFECYCLE) this.observe(dispatcher, event, kind, true);
    if (file !== undefined) {
      this.observe(dispatcher, HookEvent.SessionQuestion, NotificationKind.QuestionWaiting);
      this.observe(dispatcher, HookEvent.SessionApproval, NotificationKind.ApprovalNeeded);
      this.observe(dispatcher, HookEvent.Notification, NotificationKind.TurnFinished, false, NotificationKind.TurnFinished);
      this.observe(dispatcher, HookEvent.Notification, NotificationKind.TurnFailed, false, NotificationKind.TurnFailed);
    }
  }

  view() {
    return {
      available: this.scripts !== null,
      scripts: SESSION_HOOK_NOTICES.map((kind) => ({ kind, script: this.scripts?.[kind] ?? null, lastRun: this.runs.get(kind) ?? null })),
    };
  }

  set(kind: SessionHookNotice, script: Script | null) {
    const file = this.file;
    if (file === undefined || this.scripts === null || (script !== null && !validScript(script))) return null;
    const next = { ...this.scripts };
    if (script === null) delete next[kind];
    else next[kind] = script;
    const temp = `${file}.${newId()}.tmp`;
    mkdirSync(dirname(file), { recursive: true });
    try {
      writeFileSync(temp, JSON.stringify(next, null, 2), { mode: 0o600 });
      renameSync(temp, file);
    } finally {
      rmSync(temp, { force: true });
    }
    if (script === null) delete this.scripts[kind];
    else this.scripts[kind] = script;
    this.savedAt.set(kind, Date.now());
    this.runs.delete(kind);
    this.changed();
    return this.view();
  }

  close(): void {
    this.closing.abort();
    for (const remove of this.unregister) remove();
  }

  private observe(dispatcher: HookDispatcher, event: HookEventName, kind: SessionHookNotice, notice = false, matcher?: string): void {
    const id = `session-actions:${newId()}:${kind}`;
    dispatcher.register({ id, event, matcher, timeoutMs: SCRIPT_MS + 1_000, handler: async (payload, call) => {
      if (payload.session_id === null || payload.tenant !== this.tenant() || this.closing.signal.aborted) return;
      const work = [
        notice ? this.notify(kind, payload) : undefined,
        this.run(kind, payload, call.signal),
      ];
      await Promise.all(work);
    } });
    this.unregister.push(() => dispatcher.unregister(id));
  }

  private async notify(kind: SessionHookNotice, payload: HookPayload): Promise<void> {
    const sessionId = payload.reason === "deleted" ? null : payload.parent_session_id ?? payload.session_id;
    if (sessionId === null && typeof payload.owner_id !== "string") return;
    await (await this.bus()).publish({
      type: EventType.SessionHookObserved, source: "host", subject: typeof sessionId === "string" ? sessionId : null,
      data: { kind, session_id: sessionId, tenant: payload.tenant, ...(sessionId === null ? { owner_id: payload.owner_id } : {}) },
    });
  }

  private async run(kind: SessionHookNotice, payload: HookPayload, signal: AbortSignal): Promise<void> {
    const script = this.scripts?.[kind];
    if (script === undefined || this.file === undefined) return;
    const savedAt = this.savedAt.get(kind);
    if (savedAt !== undefined && typeof payload.at === "string" && Date.parse(payload.at) < savedAt) return;
    const at = new Date().toISOString();
    this.runs.set(kind, { status: RunStatus.Running, at });
    this.changed();
    const { event, session_id, turn_id, child_session_id, parent_session_id, ask_id, job_id, status, state, reason } = payload;
    let result: RunStatus = RunStatus.Failed;
    try {
      result = await invokeScript(script, dirname(this.file), {
        event, kind, at: payload.at, session_id, turn_id, child_session_id, parent_session_id, ask_id, job_id, status, state, reason,
      }, AbortSignal.any([signal, this.closing.signal, AbortSignal.timeout(SCRIPT_MS)]));
    } finally {
      if (this.scripts?.[kind] === script) {
        this.runs.set(kind, { status: result, at });
        this.changed();
      }
    }
    if (result !== RunStatus.Completed) throw new Error(`Session hook script ${result}`);
  }

  private changed(): void {
    if (this.closing.signal.aborted) return;
    void this.bus().then((bus) => bus.publish({
      type: EventType.SessionHookScriptChanged, source: "host", subject: null, data: { tenant: this.tenant() },
    })).catch(() => undefined);
  }
}
