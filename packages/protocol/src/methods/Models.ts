import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { page } from "../wire/Pagination";
import { Count, Id, IsoInstant, StringMap } from "../wire/Primitives";
import { ModelOffering, TURN_STATES, UsageRow } from "../wire/Views";
import { AccountUsage } from "../wire/AccountUsage";

const str = z.string();

/** The filter `usage.report` and `usage.active` share. */
const usageScope = {
  owner_id: Id.optional(),
  agent_ref: str.optional(),
  session_type: str.optional(),
  trigger: str.optional(),
  source: str.optional(),
  labels: StringMap.optional().meta({ description: "REST: repeated `label=key:value`" }),
  started_from: IsoInstant.optional().meta({ description: "Inclusive" }),
  started_to: IsoInstant.optional().meta({ description: "Exclusive" }),
};

export const models = methodsOf([
  defineMethod({
    method: "usage.accounts",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/usage/accounts`, status: 200 },
    summary: "Account subscription limits and provider balances from this host's configured credentials; never credentials or account identifiers",
    params: z.strictObject({ refresh: z.boolean().optional() }),
    result: z.object({ accounts: z.array(AccountUsage) }),
    errors: [], scope: Scope.UsageRead, host: "NEW", hostStatus: "NEW", idempotent: true,
  }),
  defineMethod({
    method: "models.list",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/models`, status: 200 },
    summary: "Every enabled offering that resolves, with its capabilities and price (never the provider's connection or credential)",
    params: z.strictObject({ provider_id: str.optional() }),
    result: page(ModelOffering),
    errors: [],
    scope: Scope.Any,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "models.get",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/models/{address}`, status: 200 },
    summary: "One offering by address (`<provider>:<model>`, URL-encoded in the path: it holds a colon)",
    params: z.strictObject({ address: str.min(1) }),
    result: ModelOffering,
    errors: ["malformed_address", "unknown_provider", "provider_disabled", "unknown_model", "model_disabled", "unknown_lab_model", "unresolvable_settings"],
    scope: Scope.Any,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "usage.report",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/usage`, status: 200 },
    summary: "Turns, tokens and priced cost over the sessions the caller may view, grouped or not",
    params: z.strictObject({
      ...usageScope,
      group_by: z
        .enum(["none", "owner", "agent", "type", "trigger", "source", "harness", "label", "aspect", "operation"])
        .default("none")
        .meta({ description: "`aspect` and `operation` group the spend of operations (the usage ledger's purposes): a row counts calls, one per attempt, in `turns`" }),
      label_key: str.optional().meta({ description: "With group_by=label, and only then" }),
    }),
    result: z.object({ rows: z.array(UsageRow) }),
    errors: ["invalid_input"],
    scope: Scope.UsageRead,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "usage.active",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/usage/active`, status: 200 },
    summary: "The turns not ended, by state, over the visible sessions",
    params: z.strictObject(usageScope),
    result: z.object({ by_state: z.partialRecord(z.enum(TURN_STATES), Count), total: Count }),
    errors: [],
    scope: Scope.UsageRead,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
]);
