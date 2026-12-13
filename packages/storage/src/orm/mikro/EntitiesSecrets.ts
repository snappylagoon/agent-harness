/**
 * The mikro adapter's schema, part: the encrypted secret store (docs/SECRETS_STORE.md). Same rules as `EntitiesCore.ts`: one
 * `EntitySchema` per table (`Columns.ts`), property for property the record's fields. The rows hold no foreign key: a tenant is a
 * label, not a table.
 */

import type { EntitySchema } from "@mikro-orm/core";

import { newSecretKeyRow, newSecretRow } from "@agent-harness/sessions";
import { type RecordEntity, epoch, integer, table, text } from "./Columns";

export const SecretEntity: EntitySchema<any> = table(
  "SecretRow",
  "secrets",
  {
    id: text("id", { primary: true }),
    tenant: text("tenant"),
    scope: text("scope"),
    ownerId: text("owner_id"),
    name: text("name"),
    ciphertext: text("ciphertext"),
    nonce: text("nonce"),
    keyVersion: integer("key_version"),
    createdBy: text("created_by"),
    createdAt: epoch("created_at", { nullable: false }),
    rotatedAt: epoch("rotated_at"),
    lastUsedAt: epoch("last_used_at"),
  },
  {
    uniques: [{ name: "ux_secrets_owner_name", properties: ["tenant", "scope", "ownerId", "name"] }],
  },
);

export const SecretKeyEntity: EntitySchema<any> = table(
  "SecretKeyRow",
  "secret_keys",
  {
    tenant: text("tenant", { primary: true }),
    keyVersion: integer("key_version", { primary: true }),
    wrappedKey: text("wrapped_key"),
    nonce: text("nonce"),
    createdAt: epoch("created_at", { nullable: false }),
    retiredAt: epoch("retired_at"),
  },
);

/** This group's entities, in the order `createSchema` may make them. */
export const SECRETS_ENTITIES: readonly EntitySchema<any>[] = [SecretEntity, SecretKeyEntity];

/** A record's fields, from its `newX` factory, with the entity that stores it. */
export const SECRETS_ENTITY_OF_RECORD: Readonly<Record<string, RecordEntity>> = {
  SecretRow: {
    entity: SecretEntity,
    fields: Object.keys(newSecretRow({ tenant: "t", scope: "tenant", ownerId: "t", name: "n", ciphertext: "c", nonce: "n", keyVersion: 1, createdBy: "c" })),
  },
  SecretKeyRow: {
    entity: SecretKeyEntity,
    fields: Object.keys(newSecretKeyRow({ tenant: "t", keyVersion: 1, wrappedKey: "k", nonce: "n" })),
  },
};
