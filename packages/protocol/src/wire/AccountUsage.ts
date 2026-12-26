import { z } from "zod";
import { AccountUsageKind, UsageAccountId } from "../AccountUsage";
import { IsoInstant } from "./Primitives";

const account = { id: z.enum(Object.values(UsageAccountId)), name: z.string(), checked_at: IsoInstant };
export const AccountUsage = z.discriminatedUnion("state", [
  z.object({ ...account, state: z.literal(AccountUsageKind.Limits), plan: z.string().nullable(), stale: z.boolean().optional(), windows: z.array(z.object({ label: z.string(), used_percent: z.number().min(0).max(100), resets_at: IsoInstant.nullable() })) }),
  z.object({ ...account, state: z.literal(AccountUsageKind.Balance), balances: z.array(z.object({ currency: z.string(), remaining: z.string(), label: z.string() })), spent: z.string().nullable(), note: z.string().nullable() }),
  z.object({ ...account, state: z.literal(AccountUsageKind.Unavailable), reason: z.string() }),
]);
