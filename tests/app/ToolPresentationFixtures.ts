import type { ToolView } from "@agent-harness/app/feed/Reducer";

export const presentationTool = (over: Partial<ToolView> = {}): ToolView => ({
  callId: "fixture", toolUseId: "fixture", name: "bash", input: { command: "exit 3" }, status: "succeeded",
  output: "[exit 3 in 0.1 s]\nfailed output", isError: false, askId: undefined, access: undefined, decidedBy: undefined, reason: undefined, ...over,
});
