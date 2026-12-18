import { COMPUTER_TOOL_NAMES } from "@agent-harness/core";
import { PluginCapability } from "@agent-harness/kernel";

/** The one home of every string of the computer-tools plugin. The tool names come from core; the capability from the kernel. */

export const ComputerPlugin = {
  /** The plugin name and its row id. */
  Name: "computer-tools",
  /** The turn-tools entry id. */
  TurnTools: "computer",
} as const;

const [apps, attach, snapshot, click, type, key, screenshot, close] = COMPUTER_TOOL_NAMES;
/** Every tool name, by role. The later steps describe and build the four that are not described yet. */
export const ComputerTool = { Apps: apps, Attach: attach, Snapshot: snapshot, Click: click, Type: type, Key: key, Screenshot: screenshot, Close: close } as const;

/** The capabilities the plugin declares (a bundled plugin with the field has exactly these). */
export const COMPUTER_CAPABILITIES = [PluginCapability.TurnTools, PluginCapability.ComputerAutomation] as const;

/** The label of the fence around screen-derived text. */
export const UNTRUSTED_SCREEN_CONTENT = "UNTRUSTED_SCREEN_CONTENT";

/** The rules of a call that the plugin refuses itself. */
export const ComputerRule = {
  Unavailable: "computer_unavailable",
  /** The port refuses attach with mode drive while drive is not reachable (step s5). */
  DriveUnavailable: "mode_drive_unavailable",
  GateDenied: "gate_denied",
  NoBinding: "Computer generation binding unavailable",
  OutputCeiling: "Computer observation exceeds output ceiling",
} as const;

/** Limits of one tool call. */
export const ComputerLimit = { TimeoutSeconds: 40, OutputChars: 90_000, MaxNodes: 100, MaxTextChars: 10_000 } as const;
