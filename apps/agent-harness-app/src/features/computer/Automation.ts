import type { ComputerActionReceipt, ComputerControllerRequest } from "@agent-harness/protocol/ComputerAutomation";
import { ComputerActionOutcome, ComputerActionPhase, ComputerReceiptKind, ComputerRefusalCode } from "@agent-harness/protocol/ComputerAutomation";
import { EventType } from "@agent-harness/event-bus";
import { newId } from "@agent-harness/core/BrowserInput";
import type { AgentClient } from "@agent-harness/client-sdk";
import { dockScope } from "../layout/useDockKeys";
import { getLayout } from "../layout/LayoutStore";
import { PaneKind } from "../layout/Constants";

/** The Tauri shell as the drain sees it. A computer target has no pane: the shell holds the one attached window. */
export interface ComputerAutomationPort {
  /** Open the native channel once. Called before the controller is bound on the host. */
  bind(): Promise<void>;
  perform(request: ComputerControllerRequest): Promise<ComputerActionReceipt>;
  cancel(actionId: string): Promise<void>;
  reset(): Promise<void>;
}
export interface ComputerAdapter { readonly automation: ComputerAutomationPort }

/** The life of one action in this app. Reported and Dropped are final. */
export const ComputerActionState = { Queued: "queued", Claimed: "claimed", Performing: "performing", Reported: "reported", Dropped: "dropped" } as const;
export type ComputerActionState = (typeof ComputerActionState)[keyof typeof ComputerActionState];
export const ComputerActionEvent = { Claimed: "claimed", ClaimEmpty: "claim_empty", Dispatched: "dispatched", ReceiptPosted: "receipt_posted", Aborted: "aborted", Failed: "failed" } as const;
export type ComputerActionEvent = (typeof ComputerActionEvent)[keyof typeof ComputerActionEvent];

const S = ComputerActionState;
const E = ComputerActionEvent;
const TRANSITIONS: Readonly<Record<ComputerActionState, Readonly<Partial<Record<ComputerActionEvent, ComputerActionState>>>>> = {
  [S.Queued]: { [E.Claimed]: S.Claimed, [E.ClaimEmpty]: S.Dropped, [E.Aborted]: S.Dropped, [E.Failed]: S.Dropped },
  [S.Claimed]: { [E.Dispatched]: S.Performing, [E.ReceiptPosted]: S.Reported, [E.Aborted]: S.Dropped, [E.Failed]: S.Dropped },
  [S.Performing]: { [E.ReceiptPosted]: S.Reported, [E.Aborted]: S.Dropped, [E.Failed]: S.Dropped },
  [S.Reported]: {},
  [S.Dropped]: {},
};
/** The one transition function. An event that is not legal in a state leaves the state as it is (a stale event). */
export const nextComputerActionState = (state: ComputerActionState, event: ComputerActionEvent): ComputerActionState => TRANSITIONS[state][event] ?? state;

const MAX_ACTION_MS = 30_000;
const MAX_CONSUMED = 256;

/** A receipt the shell could not give: refused, never a guess. Nothing was dispatched in the observe slice. */
export const refusedReceipt = (request: ComputerControllerRequest, code: typeof ComputerRefusalCode[keyof typeof ComputerRefusalCode]): ComputerActionReceipt =>
  ({ kind: ComputerReceiptKind.Refused, identity: request.identity, actionId: request.actionId, code });

/** One consumer owned by the existing app bus subscription. Events carry IDs only. A claimed action is consumed once and never replayed on reconnect. */
export function createComputerActionConsumer(client: AgentClient, port: ComputerAutomationPort) {
  const consumed = new Set<string>();
  const active = new Map<string, AbortController>();
  const instanceId = newId();
  let bound: Promise<{ controllerInstanceId: string; controllerEpoch: number }> | null = null;
  let generation = 0, stopped = false;
  let queue: Promise<void> = Promise.resolve();

  const ensureBound = (): Promise<{ controllerInstanceId: string; controllerEpoch: number }> => {
    bound ??= (async () => {
      await port.bind();
      const reference = { controllerInstanceId: instanceId, controllerEpoch: 1 };
      await client.computer.controller.bind(reference);
      return reference;
    })();
    bound.catch(() => { bound = null; });
    return bound;
  };
  const post = async (receipt: ComputerActionReceipt): Promise<void> => { await client.computer.actions.receipt({ actionId: receipt.actionId, receipt }).catch(() => undefined); };
  const cancel = (actionId: string): void => { if (!consumed.has(actionId)) return; active.get(actionId)?.abort(); void port.cancel(actionId).catch(() => undefined); };

  const run = async (actionId: string, abort: AbortController, started: number): Promise<void> => {
    let state: ComputerActionState = S.Queued;
    const step = (event: ComputerActionEvent): void => { state = nextComputerActionState(state, event); };
    const gone = (): boolean => stopped || abort.signal.aborted || generation !== started;
    let timeout: ReturnType<typeof setTimeout> | undefined;
    try {
      const reference = await ensureBound();
      if (gone()) { step(E.Aborted); return; }
      const request = await client.computer.actions.claim({ actionId, ...reference });
      if (request === null) { step(E.ClaimEmpty); return; }
      step(E.Claimed);
      const left = request.deadlineAt - Date.now();
      if (gone() || left <= 0) {
        await post(refusedReceipt(request, gone() ? ComputerRefusalCode.CancelledBeforeDispatch : ComputerRefusalCode.Expired));
        step(E.ReceiptPosted);
        return;
      }
      timeout = setTimeout(() => cancel(actionId), Math.min(left, MAX_ACTION_MS));
      step(E.Dispatched);
      let receipt: ComputerActionReceipt;
      try { receipt = await port.perform(request); }
      catch { receipt = refusedReceipt(request, ComputerRefusalCode.NativeUnavailable); }
      await post(receipt);
      step(E.ReceiptPosted);
    } catch { step(E.Failed); }
    finally { clearTimeout(timeout); active.delete(actionId); }
  };
  const enqueue = (actionId: string): void => {
    if (stopped || consumed.has(actionId)) return;
    if (consumed.size >= MAX_CONSUMED) consumed.delete(consumed.values().next().value!);
    consumed.add(actionId);
    const abort = new AbortController();
    active.set(actionId, abort);
    const started = generation;
    queue = queue.then(() => (stopped || abort.signal.aborted || generation !== started ? undefined : run(actionId, abort, started)));
  };
  const reset = (): void => { generation++; bound = null; for (const id of active.keys()) cancel(id); void port.reset().catch(() => undefined); };
  return {
    enqueue, cancel, reset,
    stop(): void { stopped = true; reset(); void client.computer.controller.unbind({}).catch(() => undefined); },
  };
}

export interface ComputerActionFeed {
  fact(item: { readonly type?: unknown; readonly data?: unknown }): void;
  reconcile(): void;
  disconnect(): void;
  stop(): void;
}
/** Host facts wake private claims; they never carry command authority. The existing single bus owner supplies initial, reconnect, gap and disconnect signals. */
export function connectComputerActions(client: AgentClient, port: ComputerAutomationPort): ComputerActionFeed {
  const consumer = createComputerActionConsumer(client, port);
  const revisions = new Map<string, number>();
  let generation = 0, stopped = false;
  const fresh = (key: string, revision: unknown): boolean => {
    if (!Number.isSafeInteger(revision) || Number(revision) < 1 || Number(revision) <= (revisions.get(key) ?? 0)) return false;
    if (revisions.size >= 1024 && !revisions.has(key)) revisions.delete(revisions.keys().next().value!);
    revisions.set(key, Number(revision));
    return true;
  };
  const disconnect = (): void => { generation++; consumer.reset(); };
  return {
    fact(item) {
      if (stopped || item.type !== EventType.ComputerActionChanged || !item.data || typeof item.data !== "object") return;
      const data = item.data as Record<string, unknown>;
      if (typeof data.action_id !== "string" || !fresh(`a:${data.action_id}`, data.revision)) return;
      if (data.state === ComputerActionPhase.Queued) consumer.enqueue(data.action_id);
      else if (data.state === ComputerActionPhase.Terminal && (data.outcome === ComputerActionOutcome.Refused || data.outcome === ComputerActionOutcome.Uncertain)) consumer.cancel(data.action_id);
    },
    reconcile() {
      if (stopped) return;
      const current = ++generation;
      const scope = dockScope();
      if (scope === null) return;
      const sessions = [...new Set(Object.values(getLayout(scope).panes).flatMap((p) => (p.kind === PaneKind.Chat && p.sessionId ? [p.sessionId] : [])))].slice(0, 16);
      for (const sessionId of sessions) {
        void client.computer.actions.pending({ sessionId, limit: 50 }).then((result) => {
          if (stopped || current !== generation) return;
          for (const item of result.items) if (item.state === ComputerActionPhase.Queued) consumer.enqueue(item.actionId);
        }).catch(() => undefined);
      }
    },
    disconnect,
    stop() { stopped = true; generation++; consumer.stop(); },
  };
}
