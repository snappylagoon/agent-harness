import { ComputerConsentState } from "@agent-harness/protocol/ComputerAutomation";
import { unavailableText } from "../computer/Texts";

/** What the Computer page shows about availability. */
export const ComputerAvailabilityKind = { Checking: "checking", NoSession: "no_session", Available: "available", Unavailable: "unavailable", Failed: "failed" } as const;
export type ComputerAvailabilityKind = (typeof ComputerAvailabilityKind)[keyof typeof ComputerAvailabilityKind];

export interface ComputerStatusFacts {
  readonly available: boolean;
  readonly reason?: string;
  readonly grant: { readonly mode: string; readonly state: string; readonly screenshots: boolean } | null;
}
export interface ComputerReading { readonly data?: ComputerStatusFacts; readonly isError: boolean }

export type ComputerPageView =
  | { readonly kind: typeof ComputerAvailabilityKind.Checking | typeof ComputerAvailabilityKind.NoSession | typeof ComputerAvailabilityKind.Failed }
  | { readonly kind: typeof ComputerAvailabilityKind.Available; readonly mode: string | null }
  | { readonly kind: typeof ComputerAvailabilityKind.Unavailable; readonly text: string };

/** The page's view from the status reads of the sessions on screen. The first session with an approved grant decides the mode; the host answers the availability the same for all. */
export function computerPageView(readings: readonly ComputerReading[]): ComputerPageView {
  if (readings.length === 0) return { kind: ComputerAvailabilityKind.NoSession };
  const answered = readings.flatMap((r) => (r.data ? [r.data] : []));
  if (answered.length === 0) return { kind: readings.every((r) => r.isError) ? ComputerAvailabilityKind.Failed : ComputerAvailabilityKind.Checking };
  const first = answered[0]!;
  if (!first.available) return { kind: ComputerAvailabilityKind.Unavailable, text: unavailableText(first.reason) };
  const active = answered.find((s) => s.grant?.state === ComputerConsentState.Approved)?.grant ?? null;
  return { kind: ComputerAvailabilityKind.Available, mode: active?.mode ?? null };
}
