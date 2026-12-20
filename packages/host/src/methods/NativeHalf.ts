import { PluginCapability } from "@agent-harness/kernel";
import { ComputerStatusReason } from "@agent-harness/core";
import { computerStatusReason } from "../computer/Port";
import type { IPluginCapabilityRow } from "../PluginGrants";


export const NativeHalfKind = { Browser: "browser", Computer: "computer" } as const;
export type NativeHalfKind = (typeof NativeHalfKind)[keyof typeof NativeHalfKind];
export type NativeHalfReason = (typeof ComputerStatusReason)[keyof typeof ComputerStatusReason];
export interface PluginNativeHalf { readonly kind: NativeHalfKind; readonly available: boolean; readonly reason?: NativeHalfReason }

export interface NativeHalfFacts { readonly browserBound: boolean; readonly computerBound: boolean; readonly windows: boolean }

const KIND_OF_CAPABILITY: Readonly<Record<string, NativeHalfKind>> = {
  [PluginCapability.BrowserAutomation]: NativeHalfKind.Browser,
  [PluginCapability.ComputerAutomation]: NativeHalfKind.Computer,
};

export function nativeHalfOf(capabilities: readonly Pick<IPluginCapabilityRow, "capability">[], facts: NativeHalfFacts): PluginNativeHalf | undefined {
  const kind = capabilities.map((row) => KIND_OF_CAPABILITY[row.capability]).find((one) => one !== undefined);
  if (kind === undefined) return undefined;
  if (kind === NativeHalfKind.Browser) return facts.browserBound ? { kind, available: true } : { kind, available: false, reason: ComputerStatusReason.NoController };
  const reason = computerStatusReason({ os: facts.windows, elevated: false, controller: facts.computerBound });
  return reason === undefined ? { kind, available: true } : { kind, available: false, reason };
}
