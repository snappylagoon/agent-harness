import { createHash } from "node:crypto";
import { z } from "zod";

const digest = z.string().regex(/^[a-f0-9]{64}$/), positive = z.number().int().positive().safe();
export const selfEditCapabilityReceiptSchema = z.strictObject({ scopeId: digest, capabilityRef: digest, registrationDigest: digest, generation: positive, expiresAt: z.number().int().positive().safe() });
export type SelfEditCapabilityReceipt = Readonly<z.infer<typeof selfEditCapabilityReceiptSchema>>;
export type SelfEditInstalledDiscovery = Readonly<{ scopeId: string; capabilityRef: string; registrationDigest: string; generation: number }>;

export const SelfEditCapabilityCurrency = { Current: "current", Missing: "missing", Mismatch: "mismatch", Expired: "expired", Revoked: "revoked" } as const;
export type SelfEditCapabilityCurrency = (typeof SelfEditCapabilityCurrency)[keyof typeof SelfEditCapabilityCurrency];

export const capabilityRefOf = (capability: string): string => createHash("sha256").update(`self_edit_capability:${capability}`).digest("hex");
export function registrationDigestOf(registration: Readonly<Record<string, unknown>>): string {
  const { capability: _secret, ...rest } = registration;
  const sort = (value: unknown): unknown => Array.isArray(value) ? value.map(sort) : value && typeof value === "object"
    ? Object.fromEntries(Object.entries(value).sort(([a], [b]) => a < b ? -1 : 1).map(([k, v]) => [k, sort(v)])) : value;
  return createHash("sha256").update(JSON.stringify(sort(rest))).digest("hex");
}
export function capabilityCurrency(input: { receipt: unknown; installed: SelfEditInstalledDiscovery | null; revoked?: boolean; now: number }): SelfEditCapabilityCurrency {
  if (input.revoked) return SelfEditCapabilityCurrency.Revoked;
  const parsed = selfEditCapabilityReceiptSchema.safeParse(input.receipt);
  if (!parsed.success || !input.installed) return SelfEditCapabilityCurrency.Missing;
  const receipt = parsed.data, installed = input.installed;
  if (receipt.scopeId !== installed.scopeId || receipt.generation !== installed.generation || receipt.capabilityRef !== installed.capabilityRef || receipt.registrationDigest !== installed.registrationDigest) return SelfEditCapabilityCurrency.Mismatch;
  return input.now >= receipt.expiresAt ? SelfEditCapabilityCurrency.Expired : SelfEditCapabilityCurrency.Current;
}
export const isCurrent = (input: Parameters<typeof capabilityCurrency>[0]): boolean => capabilityCurrency(input) === SelfEditCapabilityCurrency.Current;

export function createCapabilityRevocation() {
  const lifetime = new AbortController();
  return { signal: lifetime.signal, get revoked() { return lifetime.signal.aborted; }, revoke: () => lifetime.abort() };
}
