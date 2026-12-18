import type { IComputerActionView, IComputerAutomationPort, IComputerGeneration, IComputerReceipt } from "@agent-harness/kernel";
import { ComputerActionKind, ComputerReceiptKind, ComputerRefusalCode, ComputerUncertainCode } from "@agent-harness/core";

/**
 * An in-memory fake of the native computer engine (docs/COMPUTER.md, c2): a window list, a window tree, a snapshot and a close. No screen, no OS call, no journal.
 * It answers the typed actions the way the native engine will (receipts in camelCase), so a host test can drive the plugin end to end. One window at a time.
 */
export interface FakeNode { readonly role: string; readonly name: string; readonly value?: string; readonly password?: true; readonly children?: readonly FakeNode[] }
export interface FakeWindow { readonly windowId: string; readonly processId: number; readonly title: string; readonly processName: string; readonly tree: FakeNode }
export interface FakeAction { readonly kind: string; readonly [field: string]: unknown }

export const FAKE_WINDOWS: readonly FakeWindow[] = [
  { windowId: "w1", processId: 4101, title: "Notes", processName: "notes.exe", tree: { role: "window", name: "Notes", children: [{ role: "edit", name: "Body", value: "hello" }, { role: "button", name: "Save" }] } },
  { windowId: "w2", processId: 4102, title: "Calculator", processName: "calc.exe", tree: { role: "window", name: "Calculator", children: [{ role: "button", name: "Seven" }] } },
];

const flatten = (node: FakeNode, out: FakeNode[] = []): FakeNode[] => { out.push(node); for (const child of node.children ?? []) flatten(child, out); return out; };

export class FakeComputerEngine {
  private attached: { window: FakeWindow; targetId: string; epoch: number; snapshotId?: string } | undefined;
  private counter = 0;
  /** `uncertain`: every click, type and key ends uncertain (the mutation may have happened). `acted` records what was done to the window. */
  readonly acted: FakeAction[] = [];
  constructor(readonly windows: readonly FakeWindow[] = FAKE_WINDOWS, private readonly options: { readonly uncertain?: boolean } = {}) {}

  /** The receipt (structural, camelCase) of one action. A refusal carries a code of `ComputerRefusalCode`. */
  run(action: FakeAction, targetId?: string): { readonly targetId?: string; readonly receipt: IComputerReceipt } {
    const refuse = (code: string) => ({ ...(targetId === undefined ? {} : { targetId }), receipt: { kind: ComputerReceiptKind.Refused, code } });
    switch (action.kind) {
      case ComputerActionKind.Apps:
        return { receipt: { kind: ComputerReceiptKind.Apps, apps: this.windows.map(({ windowId, processId, title, processName }) => ({ windowId, processId, title, processName })) } };
      case ComputerActionKind.Attach: {
        const window = this.windows.find(candidate => candidate.windowId === action["windowId"]);
        if (window === undefined) return refuse(ComputerRefusalCode.UnsupportedTarget);
        if (this.attached !== undefined) return refuse(ComputerRefusalCode.Busy);
        this.attached = { window, targetId: `t${++this.counter}`, epoch: 1 };
        return { targetId: this.attached.targetId, receipt: { kind: ComputerReceiptKind.Attached, targetEpoch: 1, title: window.title } };
      }
      case ComputerActionKind.Snapshot: {
        const current = this.attached;
        if (current === undefined || current.targetId !== targetId) return refuse(ComputerRefusalCode.StaleTarget);
        if (action["expectedTargetEpoch"] !== current.epoch) return refuse(ComputerRefusalCode.StaleTarget);
        current.snapshotId = `s${++this.counter}`;
        const nodes = flatten(current.window.tree).slice(1, Number(action["maxNodes"] ?? 500) + 1).map((node, index) => ({ elementRef: `e${index + 1}`, role: node.role, name: node.name, ...(node.value === undefined ? {} : { value: node.value }) }));
        return { targetId: current.targetId, receipt: { kind: ComputerReceiptKind.Snapshot, targetEpoch: current.epoch, snapshotId: current.snapshotId, nodes, truncated: false } };
      }
      case ComputerActionKind.Click:
      case ComputerActionKind.Type:
      case ComputerActionKind.Key: {
        const current = this.attached;
        if (current === undefined || current.targetId !== targetId || action["expectedTargetEpoch"] !== current.epoch) return refuse(ComputerRefusalCode.StaleTarget);
        if (action.kind !== ComputerActionKind.Key) {
          if (action["snapshotId"] !== current.snapshotId) return refuse(ComputerRefusalCode.StaleSnapshot);
          const nodes = flatten(current.window.tree).slice(1);
          const match = /^e(\d+)$/.exec(String(action["elementRef"]));
          const node = match === null ? undefined : nodes[Number(match[1]) - 1];
          if (node === undefined) return refuse(ComputerRefusalCode.StaleElement);
          if (action.kind === ComputerActionKind.Type && node.password === true) return refuse(ComputerRefusalCode.PasswordField);
        }
        if (this.options.uncertain === true) return { targetId: current.targetId, receipt: { kind: ComputerReceiptKind.Uncertain, code: ComputerUncertainCode.MutationOutcomeUnknown } };
        this.acted.push(action);
        return { targetId: current.targetId, receipt: { kind: ComputerReceiptKind.Acted, targetEpoch: current.epoch } };
      }
      case ComputerActionKind.Close: {
        const current = this.attached;
        if (current === undefined || current.targetId !== targetId || action["expectedTargetEpoch"] !== current.epoch) return refuse(ComputerRefusalCode.StaleTarget);
        this.attached = undefined;
        return { targetId: current.targetId, receipt: { kind: ComputerReceiptKind.Closed } };
      }
      default: return refuse(ComputerRefusalCode.NativeUnavailable);
    }
  }
}

/** A port over the fake engine: `begin` gives a generation whose `prepare` runs the engine at once and `await` returns the terminal view. `unavailable` gives the refused begin. */
export function fakeComputerPort(engine: FakeComputerEngine, unavailable?: "os" | "no_owner" | "elevated_host"): IComputerAutomationPort & { readonly prepared: FakeAction[]; readonly cancelled: number } {
  const done = new Map<string, IComputerActionView>();
  const prepared: FakeAction[] = [];
  const state = { prepared, cancelled: 0 };
  const generation: IComputerGeneration = {
    check: () => undefined,
    restriction: async () => undefined,
    async prepare(call) {
      prepared.push(call.action);
      const id = `a${prepared.length}`;
      const result = engine.run(call.action, call.targetId);
      done.set(id, { id, ...(result.targetId === undefined ? {} : { targetId: result.targetId }), state: { phase: "terminal", receipt: result.receipt } });
      return id;
    },
    async await(actionId) { const view = done.get(actionId); if (view === undefined) throw new Error("computer action unavailable"); return view; },
    async capture() { throw new Error("computer capture unavailable"); },
    async cancelAll() { state.cancelled += 1; },
  };
  return {
    begin: () => (unavailable === undefined ? generation : { unavailable: true as const, reason: unavailable }),
    checkSecrets: () => undefined,
    redact: (text: string) => text,
    prepared,
    get cancelled() { return state.cancelled; },
  };
}
