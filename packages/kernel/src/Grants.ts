import { assertNever } from "@agent-harness/protocol/Never";

import type { PluginCapabilityName } from "./Capabilities";
import { isRefusedNow, PluginTrust, tierRule } from "./Trust";

export const GrantStatus = { Requested: "requested", Granted: "granted", Denied: "denied", Revoked: "revoked", Expired: "expired" } as const;
export type GrantStatus = (typeof GrantStatus)[keyof typeof GrantStatus];

export type GrantState =
  | { readonly status: typeof GrantStatus.Requested; readonly requestId: string; readonly bundleHash: string }
  | {
      readonly status: typeof GrantStatus.Granted;
      readonly grantedBy: string;
      readonly grantedAt: number;
      readonly expiresAt: number | null;
      readonly bundleHash: string;
      readonly requestId: string;
    }
  | { readonly status: typeof GrantStatus.Denied | typeof GrantStatus.Revoked | typeof GrantStatus.Expired; readonly at: number; readonly bundleHash: string };

export const GrantEventKind = {
  Declared: "declared",
  Approved: "approved",
  Denied: "denied",
  Revoked: "revoked",
  Expired: "expired",
  CodeChanged: "code_changed",
  DeclarationDropped: "declaration_dropped",
} as const;
export type GrantEventKind = (typeof GrantEventKind)[keyof typeof GrantEventKind];

export type GrantEvent =
  | { readonly kind: typeof GrantEventKind.Declared; readonly trust: PluginTrust; readonly requestId: string; readonly bundleHash: string; readonly now: number }
  | {
      readonly kind: typeof GrantEventKind.Approved;
      readonly requestId: string;
      readonly bundleHash: string;
      readonly grantedBy: string;
      readonly now: number;
      readonly expiresAt: number | null;
    }
  | { readonly kind: typeof GrantEventKind.Denied; readonly requestId: string; readonly bundleHash: string; readonly now?: number }
  | { readonly kind: typeof GrantEventKind.Revoked; readonly now: number }
  | { readonly kind: typeof GrantEventKind.Expired; readonly now: number }
  | { readonly kind: typeof GrantEventKind.CodeChanged; readonly bundleHash: string; readonly requestId: string; readonly trust?: PluginTrust }
  | { readonly kind: typeof GrantEventKind.DeclarationDropped; readonly now: number };

export const BUNDLED_GRANTOR = "bundled";

export function grantStep(record: GrantState | null, event: GrantEvent): GrantState | null {
  switch (event.kind) {
    case GrantEventKind.Declared:
      if (record === null || record.status === GrantStatus.Denied || record.status === GrantStatus.Revoked || record.status === GrantStatus.Expired) {
        return event.trust === PluginTrust.Bundled
          ? {
              status: GrantStatus.Granted,
              grantedBy: BUNDLED_GRANTOR,
              grantedAt: event.now,
              expiresAt: null,
              bundleHash: event.bundleHash,
              requestId: event.requestId,
            }
          : { status: GrantStatus.Requested, requestId: event.requestId, bundleHash: event.bundleHash };
      }
      return record;
    case GrantEventKind.Approved:
      if (record?.status !== GrantStatus.Requested || record.requestId !== event.requestId || record.bundleHash !== event.bundleHash) {
        return record;
      }
      return {
        status: GrantStatus.Granted,
        grantedBy: event.grantedBy,
        grantedAt: event.now,
        expiresAt: event.expiresAt,
        bundleHash: record.bundleHash,
        requestId: record.requestId,
      };
    case GrantEventKind.Denied:
      if (record?.status !== GrantStatus.Requested || record.requestId !== event.requestId || record.bundleHash !== event.bundleHash) {
        return record;
      }
      return { status: GrantStatus.Denied, at: event.now ?? 0, bundleHash: record.bundleHash };
    case GrantEventKind.Revoked:
      return record?.status === GrantStatus.Granted ? { status: GrantStatus.Revoked, at: event.now, bundleHash: record.bundleHash } : record;
    case GrantEventKind.Expired:
      return record?.status === GrantStatus.Granted ? { status: GrantStatus.Expired, at: event.now, bundleHash: record.bundleHash } : record;
    case GrantEventKind.CodeChanged:
      if (record?.status !== GrantStatus.Granted || event.trust === PluginTrust.Bundled || record.bundleHash === event.bundleHash) {
        return record;
      }
      return { status: GrantStatus.Requested, requestId: event.requestId, bundleHash: event.bundleHash };
    case GrantEventKind.DeclarationDropped:
      if (record === null || record.status === GrantStatus.Revoked) {
        return record;
      }
      return { status: GrantStatus.Revoked, at: event.now, bundleHash: record.bundleHash };
    default:
      return assertNever(event, "grant event");
  }
}

export function isGranted(record: GrantState | null | undefined): boolean {
  return record?.status === GrantStatus.Granted;
}

export function effectiveCapabilities(
  declared: readonly PluginCapabilityName[],
  trust: PluginTrust,
  grants: Partial<Record<PluginCapabilityName, GrantState | null>>,
  operatorAllow: readonly PluginCapabilityName[],
): PluginCapabilityName[] {
  return declared.filter((name) => {
    if (isRefusedNow(tierRule(name, trust))) {
      return false;
    }
    return trust === PluginTrust.Bundled || isGranted(grants[name]) || operatorAllow.includes(name);
  });
}
