
import type { EntitySchema } from "@mikro-orm/core";

import { newApiTokenRecord } from "@agent-harness/sessions";
import { type RecordEntity, epoch, integer, json, nullableText, table, text } from "./Columns";

export const ApiTokenEntity: EntitySchema<any> = table(
  "ApiToken",
  "api_tokens",
  {
    id: text("id", { primary: true }),
    tenant: text("tenant"),
    callerId: text("caller_id"),
    callerKind: text("caller_kind"),
    callerName: nullableText("caller_name"),
    name: text("name"),
    secretHash: text("secret_hash"),
    pepperVersion: integer("pepper_version"),
    scopes: json("scopes"),
    createdBy: text("created_by"),
    createdAt: epoch("created_at", { nullable: false }),
    lastUsedAt: epoch("last_used_at"),
    expiresAt: epoch("expires_at"),
    revokedAt: epoch("revoked_at"),
    requestsPerMinute: integer("requests_per_minute", { nullable: true }),
    maxOutputTokens: integer("max_output_tokens", { nullable: true }),
    allowedModels: json("allowed_models", { nullable: true }),
    dailyUsd: { type: "double", fieldName: "daily_usd", nullable: true },
  },
  { indexes: [{ name: "ix_api_tokens_caller", properties: ["tenant", "callerId"] }] },
);

export const AUTH_ENTITIES: readonly EntitySchema<any>[] = [ApiTokenEntity];

export const AUTH_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  ApiToken: {
    entity: ApiTokenEntity,
    fields: Object.keys(newApiTokenRecord({ id: "i", tenant: "t", callerId: "c", callerKind: "user", name: "n", secretHash: "0".repeat(64), scopes: [], createdBy: "c" })),
  },
};
