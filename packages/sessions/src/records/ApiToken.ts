import { z } from "zod";
import { AiCallerKind } from "@agent-harness/core/Authoring";
import type { Init } from "./Init";

export const ApiTokenSchema = z.object({
  id: z.string().min(1),
  tenant: z.string().min(1),
  callerId: z.string().min(1),
  callerKind: z.enum([AiCallerKind.User, AiCallerKind.Service]),
  callerName: z.string().nullable(),
  name: z.string().min(1),
  secretHash: z.string().regex(/^[0-9a-f]{64}$/),
  pepperVersion: z.number().int().nonnegative(),
  scopes: z.array(z.string().min(1)),
  createdBy: z.string().min(1),
  createdAt: z.date().nullable(),
  lastUsedAt: z.date().nullable(),
  expiresAt: z.date().nullable(),
  revokedAt: z.date().nullable(),
  requestsPerMinute: z.number().int().positive().nullable().default(null),
  maxOutputTokens: z.number().int().positive().nullable().default(null),
  allowedModels: z.array(z.string().min(1)).nullable().default(null),
  dailyUsd: z.number().positive().nullable().default(null),
});
export type ApiToken = z.infer<typeof ApiTokenSchema>;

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
