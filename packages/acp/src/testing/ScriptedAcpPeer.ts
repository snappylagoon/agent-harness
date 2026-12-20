import { AcpAgentMethod, AcpAgentNotification, AcpClientMethod, AcpClientNotification } from "../Methods.ts";
import { NdjsonFramer } from "../jsonrpc/Framer.ts";
import {
  isJsonRpcNotification,
  isJsonRpcRequest,
  JsonRpcErrorCode,
  serializeMessage,
  type JsonRpcErrorObject,
  type JsonRpcId,
  type JsonRpcMessage,
  type JsonRpcRequest,
  type JsonRpcResponse,
} from "../jsonrpc/Messages.ts";
import { AcpConnection, type AcpConnectionOptions } from "../jsonrpc/Connection.ts";
import { createAcpPipePair, type AcpDuplex } from "../jsonrpc/Transport.ts";

export const AcpPeerRole = {
  Agent: "agent",
  Client: "client",
} as const;
export type AcpPeerRole = (typeof AcpPeerRole)[keyof typeof AcpPeerRole];

type Matcher = unknown | ((value: unknown) => boolean);
type ResultOf = unknown | ((params: unknown) => unknown);

export type PeerStep =
  | { kind: "expect"; method: string; params?: Matcher; label?: string; reply?: ResultOf; error?: JsonRpcErrorObject }
  | { kind: "reply"; to?: string; result?: ResultOf; error?: JsonRpcErrorObject }
  | { kind: "notify"; method: string; params?: unknown }
  | { kind: "request"; method: string; params?: unknown; result?: Matcher; error?: Partial<JsonRpcErrorObject>; onAnswer?: (answer: { result?: unknown; error?: JsonRpcErrorObject }) => void }
  | { kind: "delay"; ms: number }
  | { kind: "close" };

export const step = {
  expect: (method: string, params?: Matcher, rest: { label?: string; reply?: ResultOf; error?: JsonRpcErrorObject } = {}): PeerStep => ({ kind: "expect", method, params, ...rest }),
  reply: (result?: ResultOf, to?: string): PeerStep => ({ kind: "reply", result, to }),
  replyError: (error: JsonRpcErrorObject, to?: string): PeerStep => ({ kind: "reply", error, to }),
  notify: (method: string, params?: unknown): PeerStep => ({ kind: "notify", method, params }),
  request: (method: string, params?: unknown, rest: { result?: Matcher; onAnswer?: (a: { result?: unknown; error?: JsonRpcErrorObject }) => void } = {}): PeerStep => ({ kind: "request", method, params, ...rest }),
  delay: (ms: number): PeerStep => ({ kind: "delay", ms }),
  close: (): PeerStep => ({ kind: "close" }),
};

export function matchesPartial(actual: unknown, expected: unknown): boolean {
  if (typeof expected === "function") return Boolean((expected as (v: unknown) => boolean)(actual));
  if (expected === null || typeof expected !== "object") return actual === expected;
  if (Array.isArray(expected)) {
    return Array.isArray(actual) && actual.length === expected.length && expected.every((e, i) => matchesPartial(actual[i], e));
  }
  if (actual === null || typeof actual !== "object" || Array.isArray(actual)) return false;
  return Object.entries(expected).every(([k, v]) => matchesPartial((actual as Record<string, unknown>)[k], v));
}

export interface ScriptedAcpPeerOptions {
  role: AcpPeerRole;
  script: PeerStep[];
}

const PeerPhase = { Idle: "idle", Running: "running", Disposed: "disposed" } as const;
type PeerPhase = (typeof PeerPhase)[keyof typeof PeerPhase];

interface PendingExpectReply {
  id: JsonRpcId;
  params: unknown;
  method: string;
}

export class ScriptedAcpPeer {
  readonly role: AcpPeerRole;
  readonly errors: string[] = [];
  readonly received: JsonRpcMessage[] = [];
  readonly sent: JsonRpcMessage[] = [];

  private duplex: AcpDuplex | undefined;
  private readonly framer = new NdjsonFramer();
  private cursor = 0;
  private readonly inbox: JsonRpcMessage[] = [];
  private readonly unanswered = new Map<string, PendingExpectReply>();
  private unansweredOrder: string[] = [];
  private awaiting: { id: JsonRpcId; step: Extract<PeerStep, { kind: "request" }> } | undefined;
  private delayTimer: ReturnType<typeof setTimeout> | undefined;
  private nextRequestId = 1;
  private nextAnon = 0;
  private waiters: Array<() => void> = [];
  private phase: PeerPhase = PeerPhase.Idle;

  constructor(
    private readonly script: PeerStep[],
    role: AcpPeerRole,
  ) {
    this.role = role;
  }

  attach(duplex: AcpDuplex): this {
    this.duplex = duplex;
    duplex.onData((chunk) => this.onChunk(chunk));
    duplex.onClose(() => this.wake());
    this.advance();
    return this;
  }

  get finished(): boolean {
    return this.cursor >= this.script.length && this.awaiting === undefined && this.errors.length === 0;
  }

  done(timeoutMs = 2000): Promise<void> {
    return new Promise((resolve, reject) => {
      const check = (): boolean => {
        if (this.errors.length > 0) {
          cleanup();
          reject(new Error(`scripted ${this.role} peer: ${this.errors.join("; ")}`));
          return true;
        }
        if (this.cursor >= this.script.length && !this.awaiting) {
          cleanup();
          resolve();
          return true;
        }
        return false;
      };
      const timer = setTimeout(() => {
        cleanup();
        reject(new Error(`scripted ${this.role} peer: unmet step ${this.cursor}: ${this.describeStep()}`));
      }, timeoutMs);
      const waiter = () => void check();
      const cleanup = () => {
        clearTimeout(timer);
        this.waiters = this.waiters.filter((w) => w !== waiter);
      };
      if (!check()) this.waiters.push(waiter);
    });
  }

  assertDone(): void {
    if (this.errors.length > 0) throw new Error(`scripted ${this.role} peer: ${this.errors.join("; ")}`);
    if (this.cursor < this.script.length || this.awaiting) {
      throw new Error(`scripted ${this.role} peer: unmet step ${this.cursor}: ${this.describeStep()}`);
    }
  }

  dispose(): void {
    this.phase = PeerPhase.Disposed;
    if (this.delayTimer) clearTimeout(this.delayTimer);
    try {
      this.duplex?.close();
    } catch {
    }
  }


  private describeStep(): string {
    const s = this.script[this.cursor];
    if (this.awaiting) return `waiting for the answer to ${this.awaiting.step.method}`;
    if (!s) return "script finished";
    return s.kind === "expect" || s.kind === "notify" || s.kind === "request" ? `${s.kind} ${s.method}` : s.kind;
  }

  private wake(): void {
    for (const w of [...this.waiters]) w();
  }

  private fail(message: string): void {
    this.errors.push(`step ${this.cursor} (${this.describeStep()}): ${message}`);
    this.wake();
  }

  private onChunk(chunk: string): void {
    for (const ev of this.framer.push(chunk)) {
      if (!ev.ok) {
        this.errors.push(`unreadable frame from the other side: ${ev.error.detail}`);
        continue;
      }
      this.received.push(ev.message);
      this.inbox.push(ev.message);
    }
    this.advance();
  }

  private write(message: JsonRpcMessage): void {
    this.sent.push(message);
    try {
      this.duplex?.write(serializeMessage(message));
    } catch (e) {
      this.errors.push(`write failed: ${e instanceof Error ? e.message : String(e)}`);
    }
  }

  private advance(): void {
    if (this.phase !== PeerPhase.Idle) return;
    this.phase = PeerPhase.Running;
    try {
      for (;;) {
        if (this.awaiting) {
          if (!this.consumeAnswer()) break;
          continue;
        }
        const s = this.script[this.cursor];
        if (!s) {
          this.drainExtra();
          break;
        }
        if (s.kind === "delay") {
          if (this.delayTimer) break;
          this.delayTimer = setTimeout(() => {
            this.delayTimer = undefined;
            this.cursor++;
            this.advance();
          }, s.ms);
          break;
        }
        if (s.kind === "notify") {
          this.write({ jsonrpc: "2.0", method: s.method, ...(s.params === undefined ? {} : { params: s.params }) });
          this.cursor++;
        } else if (s.kind === "close") {
          this.cursor++;
          this.duplex?.close();
        } else if (s.kind === "request") {
          const id = this.nextRequestId++;
          this.write({ jsonrpc: "2.0", id, method: s.method, ...(s.params === undefined ? {} : { params: s.params }) });
          this.awaiting = { id, step: s };
        } else if (s.kind === "reply") {
          this.runReply(s);
          this.cursor++;
        } else {
          if (!this.consumeExpect(s)) break;
        }
      }
    } finally {
      if (this.phase === PeerPhase.Running) this.phase = PeerPhase.Idle;
      this.wake();
    }
  }

  private runReply(s: Extract<PeerStep, { kind: "reply" }>): void {
    const label = s.to ?? this.unansweredOrder[this.unansweredOrder.length - 1];
    const pending = label === undefined ? undefined : this.unanswered.get(label);
    if (!pending || label === undefined) {
      this.fail(`reply step has no unanswered request${s.to ? ` labelled ${s.to}` : ""}`);
      return;
    }
    this.unanswered.delete(label);
    this.unansweredOrder = this.unansweredOrder.filter((l) => l !== label);
    this.answer(pending, s.result, s.error);
  }

  private answer(p: PendingExpectReply, result: ResultOf, error: JsonRpcErrorObject | undefined): void {
    if (error) this.write({ jsonrpc: "2.0", id: p.id, error });
    else {
      const value = typeof result === "function" ? (result as (params: unknown) => unknown)(p.params) : result;
      this.write({ jsonrpc: "2.0", id: p.id, result: value === undefined ? null : value });
    }
  }

  private consumeExpect(s: Extract<PeerStep, { kind: "expect" }>): boolean {
    const idx = this.inbox.findIndex((m) => !isResponse(m));
    if (idx === -1) return false;
    const m = this.inbox.splice(idx, 1)[0] as JsonRpcRequest | (JsonRpcMessage & { method: string });
    const params = "params" in m ? m.params : undefined;
    const method = (m as { method: string }).method;
    if (method !== s.method || (s.params !== undefined && !matchesPartial(params, s.params))) {
      this.fail(`expected ${s.method}${s.params === undefined ? "" : ` with ${JSON.stringify(s.params)}`}, got ${method} with ${JSON.stringify(params)}`);
      if (isJsonRpcRequest(m)) this.write({ jsonrpc: "2.0", id: m.id, error: { code: JsonRpcErrorCode.InternalError, message: "unexpected request in script" } });
      this.cursor = this.script.length;
      return false;
    }
    this.cursor++;
    if (isJsonRpcRequest(m)) {
      const pending: PendingExpectReply = { id: m.id, params, method };
      if (s.reply !== undefined || s.error) this.answer(pending, s.reply, s.error);
      else {
        const label = s.label ?? `#${this.nextAnon++}`;
        this.unanswered.set(label, pending);
        this.unansweredOrder.push(label);
      }
    }
    return true;
  }

  private consumeAnswer(): boolean {
    const awaiting = this.awaiting;
    if (!awaiting) return false;
    const idx = this.inbox.findIndex((m) => isResponse(m) && (m as JsonRpcResponse).id === awaiting.id);
    if (idx === -1) return false;
    const m = this.inbox.splice(idx, 1)[0] as JsonRpcResponse;
    this.awaiting = undefined;
    this.cursor++;
    const st = awaiting.step;
    if ("error" in m) {
      if (!st.error) this.fail(`${st.method} was answered with an error: ${JSON.stringify(m.error)}`);
      else if (!matchesPartial(m.error, st.error)) this.fail(`${st.method} error ${JSON.stringify(m.error)} does not match ${JSON.stringify(st.error)}`);
      st.onAnswer?.({ error: m.error });
    } else {
      if (st.error) this.fail(`${st.method} should have been answered with an error`);
      else if (st.result !== undefined && !matchesPartial(m.result, st.result)) this.fail(`${st.method} result ${JSON.stringify(m.result)} does not match ${JSON.stringify(st.result)}`);
      st.onAnswer?.({ result: m.result });
    }
    return true;
  }

  private drainExtra(): void {
    for (const m of this.inbox.splice(0)) {
      if (isResponse(m)) continue;
      const method = (m as { method: string }).method;
      this.fail(`unexpected ${method} after the script ended`);
      if (isJsonRpcRequest(m)) this.write({ jsonrpc: "2.0", id: m.id, error: { code: JsonRpcErrorCode.InternalError, message: "unexpected request after script end" } });
    }
  }
}

function isResponse(m: JsonRpcMessage): boolean {
  return !isJsonRpcRequest(m) && !isJsonRpcNotification(m);
}


export function createScriptedAcpPeer(options: ScriptedAcpPeerOptions & { chunkSize?: number }): { peer: ScriptedAcpPeer; duplex: AcpDuplex } {
  const [mine, theirs] = createAcpPipePair(options.chunkSize === undefined ? {} : { chunkSize: options.chunkSize });
  const peer = new ScriptedAcpPeer(options.script, options.role).attach(theirs);
  return { peer, duplex: mine };
}

export function connectScriptedAcpPeer(
  options: ScriptedAcpPeerOptions & { chunkSize?: number; connection?: AcpConnectionOptions },
): { peer: ScriptedAcpPeer; connection: AcpConnection } {
  const { peer, duplex } = createScriptedAcpPeer(options);
  return { peer, connection: new AcpConnection(duplex, options.connection) };
}


export function replayJsonl(lines: readonly string[], role: AcpPeerRole, options: { matchParams?: boolean } = {}): PeerStep[] {
  const agentIn: ReadonlySet<string> = new Set<string>([...Object.values(AcpAgentMethod), ...Object.values(AcpAgentNotification)]);
  const clientIn: ReadonlySet<string> = new Set<string>([...Object.values(AcpClientMethod), ...Object.values(AcpClientNotification)]);

  type Rec = { dir: "in" | "out"; msg: JsonRpcMessage };
  const records: Rec[] = [];
  const requestDir = new Map<string, "in" | "out">();
  for (const [n, raw] of lines.entries()) {
    const text = raw.trim();
    if (text === "" || text.startsWith("#")) continue;
    let value: unknown;
    try {
      value = JSON.parse(text);
    } catch {
      throw new Error(`replayJsonl line ${n + 1}: not JSON`);
    }
    const obj = value as { direction?: unknown; message?: unknown; line?: unknown };
    let dir: "in" | "out" | undefined;
    let msg: unknown = value;
    if (obj && typeof obj === "object" && (obj.direction === "in" || obj.direction === "out")) {
      dir = obj.direction;
      msg = typeof obj.line === "string" ? JSON.parse(obj.line) : obj.message;
    }
    const m = msg as JsonRpcMessage;
    if (!m || typeof m !== "object" || (m as { jsonrpc?: unknown }).jsonrpc !== "2.0") throw new Error(`replayJsonl line ${n + 1}: not a JSON-RPC frame`);
    if (!dir) {
      if ("method" in m) {
        const mine = role === AcpPeerRole.Agent ? agentIn : clientIn;
        dir = mine.has(m.method) ? "in" : "out";
      } else {
        const asked = requestDir.get(String((m as JsonRpcResponse).id));
        if (!asked) throw new Error(`replayJsonl line ${n + 1}: response without a request`);
        dir = asked === "in" ? "out" : "in";
      }
    }
    if ("method" in m && "id" in m) requestDir.set(String(m.id), dir);
    records.push({ dir, msg: m });
  }

  const answers = new Map<string, JsonRpcResponse>();
  for (const r of records) if (!("method" in r.msg) && r.dir === "in") answers.set(String((r.msg as JsonRpcResponse).id), r.msg as JsonRpcResponse);

  const steps: PeerStep[] = [];
  for (const r of records) {
    const m = r.msg;
    if ("method" in m) {
      const isReq = "id" in m;
      if (r.dir === "in") {
        steps.push({ kind: "expect", method: m.method, ...(options.matchParams && m.params !== undefined ? { params: m.params } : {}), ...(isReq ? { label: String((m as JsonRpcRequest).id) } : {}) });
      } else if (isReq) {
        const ans = answers.get(String((m as JsonRpcRequest).id));
        steps.push({
          kind: "request",
          method: m.method,
          params: m.params,
          ...(ans && "result" in ans && options.matchParams ? { result: ans.result } : {}),
          ...(ans && "error" in ans ? { error: ans.error } : {}),
        });
      } else steps.push({ kind: "notify", method: m.method, params: m.params });
    } else if (r.dir === "out") {
      const resp = m as JsonRpcResponse;
      steps.push({ kind: "reply", to: String(resp.id), ...("error" in resp ? { error: resp.error } : { result: resp.result }) });
    }
  }
  return steps;
}
