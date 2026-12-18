import { Channel, invoke } from "@tauri-apps/api/core";
import { newId } from "@agent-harness/core/BrowserInput";
import { ComputerActionReceiptWireSchema, ComputerControllerRequestWireSchema, computerActionReceipt } from "@agent-harness/protocol/ComputerAutomation";
import { fromWire, toWire } from "@agent-harness/protocol";
import type { ComputerAdapter } from "../features/computer/Automation";
import { ComputerShellCommandKind, parseShellFact } from "../features/computer/Shell";
import type { ComputerShellFactKind } from "../features/computer/Shell";

/** The Tauri command names and operation kinds: the one home (src-tauri/src/computer/mod.rs reads the same words). */
export const ComputerNativeCommand = {
  Connect: "computer_connect",
  Command: "computer_command",
  Control: "computer_control",
} as const;
export const ComputerNativeOperation = { Capabilities: "capabilities", Perform: "perform", Cancel: "cancel", Capture: "capture", ReleaseCapture: "release_capture", Reset: "reset" } as const;

/** One trusted-shell native channel for the computer read engine. The facts channel is opened once; its takeover and stop facts go to the person's controls (features/computer/Facts.ts). */
export function nativeComputer(): ComputerAdapter {
  const facts = new Channel<unknown>();
  const listeners = new Set<(kind: ComputerShellFactKind) => void>();
  facts.onmessage = (message) => {
    const kind = parseShellFact(message);
    if (kind !== null) for (const listener of [...listeners]) listener(kind);
  };
  const adapterId = newId();
  let connection: Promise<void> | null = null;
  const command = (kind: string): Promise<void> => invoke<void>(ComputerNativeCommand.Command, { adapterId, command: { kind } });
  const control = (operation: Record<string, unknown>): Promise<unknown> => invoke(ComputerNativeCommand.Control, { operation });
  return {
    automation: {
      async bind() {
        connection ??= invoke<void>(ComputerNativeCommand.Connect, { adapterId, facts }).catch((error) => { connection = null; throw error; });
        await connection;
      },
      async perform(request) {
        const wire = toWire(ComputerControllerRequestWireSchema, request);
        const value = await control({ kind: ComputerNativeOperation.Perform, request: wire });
        return computerActionReceipt(fromWire(ComputerActionReceiptWireSchema, ComputerActionReceiptWireSchema.parse(value)));
      },
      async cancel(actionId) { await control({ kind: ComputerNativeOperation.Cancel, action_id: actionId }); },
      async reset() { await control({ kind: ComputerNativeOperation.Reset }); },
      async capture(actionId) {
        const value = await control({ kind: ComputerNativeOperation.Capture, action_id: actionId }).catch(() => null);
        const data = (value as { data_base64?: unknown } | null)?.data_base64;
        return typeof data === "string" ? data : null;
      },
      async releaseCapture(actionId) { await control({ kind: ComputerNativeOperation.ReleaseCapture, action_id: actionId }); },
    },
    shell: {
      onFact(listener) { listeners.add(listener); return () => { listeners.delete(listener); }; },
      releaseAll: () => command(ComputerShellCommandKind.ReleaseAll),
      resume: () => command(ComputerShellCommandKind.Resume),
    },
  };
}
