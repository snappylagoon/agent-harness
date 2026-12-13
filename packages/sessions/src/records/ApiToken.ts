import { z } from "zod";
import { AiCallerKind } from "@agent-harness/core";
import type { Init } from "./Init";

/**
 * One API token of the `auth` seam (docs/AUTH.md): a row of `api_tokens`. The token itself (`agha_<id>_<secret>`) is never stored;
 * the row has the public `id` and `secretHash`, the keyed hash of the secret. A token resolves to the caller it names
 * (`callerId`, `callerKind`, `callerName`) in its `tenant`, with `scopes`.
 */
export const ApiTokenSchema = z.object({
  /** The public id inside the token (12 URL-safe characters). Not from `newId`: the token carries it. */
  id: z.string().min(1),
  tenant: z.string().min(1),
  callerId: z.string().min(1),
  callerKind: z.enum([AiCallerKind.User, AiCallerKind.Service]),
  callerName: z.string().nullable(),
  /** What the token is for, as its admin named it. */
  name: z.string().min(1),
  /** `HMAC-SHA-256(secret, pepper)` in lowercase hex. Only `IApiTokens.getForAuth` returns it. */
  secretHash: z.string().regex(/^[0-9a-f]{64}$/),
  /** The version of the pepper the hash was made with. */
  pepperVersion: z.number().int().nonnegative(),
  scopes: z.array(z.string().min(1)),
  /** The caller id of the admin who made it. */
  createdBy: z.string().min(1),
  /** Null until stored: the repository sets it. */
  createdAt: z.date().nullable(),
  lastUsedAt: z.date().nullable(),
  expiresAt: z.date().nullable(),
  revokedAt: z.date().nullable(),
  // Limits of the model API (docs/AUTH.md, "Model API seam"). Null: no limit on that axis; a token with every one null is unlimited.
  /** Calls a minute (a token bucket). */
  requestsPerMinute: z.number().int().positive().nullable().default(null),
  /** The most output tokens one call may ask for. */
  maxOutputTokens: z.number().int().positive().nullable().default(null),
  /** Card ids or patterns (`*` matches any run of characters) the token may call; null: any model. */
  allowedModels: z.array(z.string().min(1)).nullable().default(null),
  /** The most USD the token may spend a UTC day, from the ledger. */
  dailyUsd: z.number().positive().nullable().default(null),
});
export type ApiToken = z.infer<typeof ApiTokenSchema>;

/** A token as a list shows it: everything but the hash. */
export type ApiTokenInfo = Omit<ApiToken, "secretHash">;

export function newApiTokenRecord(
  init: Init<ApiToken, "id" | "tenant" | "callerId" | "callerKind" | "name" | "secretHash" | "scopes" | "createdBy">,
): ApiToken {
  return {
    callerName: null,
    pepperVersion: 1,
    createdAt: null,
    lastUsedAt: null,
    expiresAt: null,
    revokedAt: null,
    requestsPerMinute: null,
    maxOutputTokens: null,
    allowedModels: null,
    dailyUsd: null,
    ...init,
  };
}
