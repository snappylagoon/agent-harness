import { z } from "zod";

import type { HookEventName } from "./Names";

export const HOOK_DEFAULT_TENANT = "default";

export const HOOK_BASE_SHAPE = {
  session_id: z.string().min(1).nullable(),
  tenant: z.string().min(1),
  turn_id: z.string().min(1).nullable(),
  at: z.iso.datetime(),
  seq: z.number().int().min(1).nullable(),
};

export function hookPayload<N extends HookEventName, Shape extends z.ZodRawShape>(name: N, shape: Shape) {
  return z.strictObject({ event: z.literal(name), ...HOOK_BASE_SHAPE, ...shape });
}

export type HookPayload = { readonly event: HookEventName; readonly [field: string]: unknown };

export type HookContext = {
  readonly sessionId: string | null;
  readonly tenant: string;
  readonly turnId: string | null;
};

export const isoOrNull = (date: Date | null): string | null => (date === null ? null : date.toISOString());
