import { PluginCapability } from "@agent-harness/kernel";
import { ComputerStatusReason } from "@agent-harness/core";
import { computerStatusReason } from "../computer/Port";
import type { IPluginCapabilityRow } from "../PluginGrants";

// The native half of a plugin (docs/specs/2026-12-18-native-half-plan.md): derived from the capability the plugin declares, never set by the plugin.
// Settings > Extensions shows it as one availability row, so a plugin that waits for its native controller says so.

export const NativeHalfKind = { Browser: "browser", Computer: "computer" } as const;
export type NativeHalfKind = (typeof NativeHalfKind)[keyof typeof NativeHalfKind];
/** `os`, `elevated_host` and `no_controller` are the words of `computer.status`; the browser reports only `no_controller`. */
export type NativeHalfReason = (typeof ComputerStatusReason)[keyof typeof ComputerStatusReason];
export interface PluginNativeHalf { readonly kind: NativeHalfKind; readonly available: boolean; readonly reason?: NativeHalfReason }

/** What the host knows of the two relays, read at the call: whether a controller is bound now. */
export interface NativeHalfFacts { readonly browserBound: boolean; readonly computerBound: boolean; readonly windows: boolean }

const KIND_OF_CAPABILITY: Readonly<Record<string, NativeHalfKind>> = {
  [PluginCapability.BrowserAutomation]: NativeHalfKind.Browser,
  [PluginCapability.ComputerAutomation]: NativeHalfKind.Computer,
};

/** The native half of a plugin from its declared capabilities, or undefined when it has none. The first native capability decides. */
export function nativeHalfOf(capabilities: readonly Pick<IPluginCapabilityRow, "capability">[], facts: NativeHalfFacts): PluginNativeHalf | undefined {
  const kind = capabilities.map((row) => KIND_OF_CAPABILITY[row.capability]).find((one) => one !== undefined);
  if (kind === undefined) return undefined;
  if (kind === NativeHalfKind.Browser) return facts.browserBound ? { kind, available: true } : { kind, available: false, reason: ComputerStatusReason.NoController };
  const reason = computerStatusReason({ os: facts.windows, elevated: false, controller: facts.computerBound });
  return reason === undefined ? { kind, available: true } : { kind, available: false, reason };
}
