import { ComputerStatusReason, ComputerTargetReason } from "@agent-harness/protocol/ComputerAutomation";

/** Why the window waits for the person. */
export function reasonText(reason: string): string {
  switch (reason) {
    case ComputerTargetReason.UserTakeover: return "You took over the input. Resume to give the window back.";
    case ComputerTargetReason.ElevatedWindow: return "A window with administrator rights has the focus, which the app cannot control. Resume when it is gone.";
    case ComputerTargetReason.SecureInput: return "A secure input has the focus. Resume when you are done.";
    default: return "The agent waits for you. Resume to give the window back.";
  }
}

/** Why computer use is unavailable, and what is missing. */
export function unavailableText(reason: string | undefined): string {
  switch (reason) {
    case ComputerStatusReason.Os: return "This computer is not running Windows. Computer use needs Windows.";
    case ComputerStatusReason.ElevatedHost: return "The host runs with administrator rights. Start it without them to use the computer.";
    case ComputerStatusReason.NoController: return "The desktop app's native controller is not connected. Open the desktop app on this computer.";
    default: return "Computer use is not available.";
  }
}
