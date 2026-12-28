// Host bridge contracts erase at runtime. Keep the exact engine service shapes.
export type {
  IBrowserReceipt, IBrowserActionView, IBrowserCaptureView, IBrowserCall,
  IBrowserGeneration, IBrowserAutomationPort,
  IComputerReceipt, IComputerActionView, IComputerCaptureView, IComputerCall,
  IComputerGeneration, IComputerAutomationPort, IComputerUseService,
  IDictationUtterance, IDictationPort, IDictationService, ComputerUnavailableReasonName,
} from "@agent-harness/kernel/Authoring";
export { ComputerUnavailableReason } from "@agent-harness/kernel/Authoring";
export { ComputerActionKind, ComputerGrantMode, COMPUTER_CONTROLLER_LIMITS } from "@agent-harness/protocol/ComputerAutomation";
export { AiFileSchema, COMPUTER_TOOL_NAMES } from "@agent-harness/core/Authoring";
export { AiToolErrorKind, aiToolError } from "@agent-harness/agent/tools/Contract";
export { modelSchemaOf } from "@agent-harness/agent/Authoring";
export * from "./Wave8Host";
