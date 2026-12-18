import { Channel, invoke } from "@tauri-apps/api/core";
import { newId } from "@agent-harness/core/BrowserInput";
import { ComputerActionReceiptWireSchema, ComputerControllerRequestWireSchema, computerActionReceipt } from "@agent-harness/protocol/ComputerAutomation";
import { fromWire, toWire } from "@agent-harness/protocol";
import type { ComputerAdapter } from "../features/computer/Automation";

/** The Tauri command names and operation kinds: the one home (src-tauri/src/computer/mod.rs reads the same words). */
export const ComputerNativeCommand = {
  Connect: "computer_connect",
  Command: "computer_command",
  Control: "computer_control",
} as const;
export const ComputerNativeOperation = { Capabilities: "capabilities", Perform: "perform", Cancel: "cancel", Reset: "reset" } as const;

/** One trusted-shell native channel for the computer read engine. The facts channel is opened once and carries nothing the drain acts on. */
export function nativeComputer(): ComputerAdapter {
  const facts = new Channel<unknown>();
  facts.onmessage = () => undefined;
  const adapterId = newId();
  let connection: Promise<void> | null = null;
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
    },
  };
}
