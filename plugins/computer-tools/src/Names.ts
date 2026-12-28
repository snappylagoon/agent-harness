import { COMPUTER_TOOL_NAMES } from "@agent-harness/plugin-sdk";
import { PluginCapability } from "@agent-harness/plugin-sdk";


export const ComputerPlugin = {
  Name: "computer-tools",
  TurnTools: "computer",
} as const;

const [apps, attach, snapshot, click, type, key, screenshot, close] = COMPUTER_TOOL_NAMES;
export const ComputerTool = { Apps: apps, Attach: attach, Snapshot: snapshot, Click: click, Type: type, Key: key, Screenshot: screenshot, Close: close } as const;

export const COMPUTER_CAPABILITIES = [PluginCapability.TurnTools, PluginCapability.ComputerAutomation] as const;

export const UNTRUSTED_SCREEN_CONTENT = "UNTRUSTED_SCREEN_CONTENT";

export const ComputerRule = {
  Unavailable: "computer_unavailable",
  DriveUnavailable: "mode_drive_unavailable",
  GateDenied: "gate_denied",
  NoBinding: "Computer generation binding unavailable",
  OutputCeiling: "Computer observation exceeds output ceiling",
} as const;

export const ComputerLimit = { TimeoutSeconds: 40, OutputChars: 90_000, MaxNodes: 100, MaxTextChars: 10_000 } as const;
