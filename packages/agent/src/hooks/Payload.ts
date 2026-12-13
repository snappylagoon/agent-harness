import { z } from "zod";

import type { HookEventName } from "./Names";

/** The tenant of a hook payload when the run has none (a bare agent): the deployment's default. */
export const HOOK_DEFAULT_TENANT = "default";

/**
 * The fields every payload carries, whatever the event. `session_id` is `null` for an agent run outside a session; `turn_id`
 * and `seq` are `null` for an event outside a turn (a session closed, a host started). `at` is an ISO instant.
 */
export const HOOK_BASE_SHAPE = {
  session_id: z.string().min(1).nullable(),
  tenant: z.string().min(1),
  turn_id: z.string().min(1).nullable(),
  at: z.iso.datetime(),
  seq: z.number().int().min(1).nullable(),
};

/** The payload schema of an event: strict, with the base fields and the event's own. */
export function hookPayload<N extends HookEventName, Shape extends z.ZodRawShape>(name: N, shape: Shape) {
  return z.strictObject({ event: z.literal(name), ...HOOK_BASE_SHAPE, ...shape });
}

/** A payload as a hook receives it: the base fields and the event's own, parsed. */
export type HookPayload = { readonly event: HookEventName; readonly [field: string]: unknown };

/** Whom a payload is about: what a run or a session knows before any event. */
export type HookContext = {
  readonly sessionId: string | null;
  readonly tenant: string;
  readonly turnId: string | null;
};

/** An instant as the ISO text a payload carries; `null` stays `null`. */
export const isoOrNull = (date: Date | null): string | null => (date === null ? null : date.toISOString());
