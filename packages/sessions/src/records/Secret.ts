import { z } from "zod";
import { newId } from "@agent-harness/core";
import type { Init } from "./Init";

/**
 * The rows behind the encrypted secret store (`secret:db:`, docs/SECRETS_STORE.md): `secrets` holds a value as AES-256-GCM
 * ciphertext, `secret_keys` holds each tenant's data key wrapped by the master key (which is never in the database).
 * Binary columns are stored as standard base64 text so every database holds them the same way.
 */

/** Whose a secret is: the tenant's (an admin sets it) or one person's own. */
export const SecretScope = {
  Tenant: "tenant",
  User: "user",
} as const;
export type SecretScope = (typeof SecretScope)[keyof typeof SecretScope];

export const SecretRowSchema = z.object({
  /** From `newId`. */
  id: z.string().min(1),
  tenant: z.string().min(1),
  scope: z.enum([SecretScope.Tenant, SecretScope.User]),
  /** The tenant id for tenant scope, the caller's id for user scope. */
  ownerId: z.string().min(1),
  name: z.string().min(1),
  /** AES-256-GCM ciphertext with its tag, base64. */
  ciphertext: z.string().min(1),
  /** The 96-bit nonce this value was encrypted with, base64. Never reused. */
  nonce: z.string().min(1),
  /** The version of the tenant data key that encrypted it (`SecretKeyRow.keyVersion`). */
  keyVersion: z.number().int().positive(),
  createdBy: z.string().min(1),
  /** Null until stored: the repository sets it. */
  createdAt: z.date().nullable(),
  /** When the value was last replaced; null for a value never replaced. */
  rotatedAt: z.date().nullable(),
  /** When the provider last resolved it (at most once a minute). */
  lastUsedAt: z.date().nullable(),
});
export type SecretRow = z.infer<typeof SecretRowSchema>;

/** A secret without its value: what a list returns. A list never carries `ciphertext` or `nonce`. */
export type SecretMeta = Omit<SecretRow, "ciphertext" | "nonce">;

export function newSecretRow(init: Init<SecretRow, "tenant" | "scope" | "ownerId" | "name" | "ciphertext" | "nonce" | "keyVersion" | "createdBy">): SecretRow {
  return { id: newId(), createdAt: null, rotatedAt: null, lastUsedAt: null, ...init };
}

export const SecretKeyRowSchema = z.object({
  tenant: z.string().min(1),
  /** 1, 2, ...: a data key is replaced by a new version, never changed. */
  keyVersion: z.number().int().positive(),
  /** The 32-byte data key, AES-GCM wrapped by the master key, base64. */
  wrappedKey: z.string().min(1),
  /** The nonce of the wrap, base64. */
  nonce: z.string().min(1),
  createdAt: z.date().nullable(),
  /** Set when a newer version replaced it and no secret uses it any more. */
  retiredAt: z.date().nullable(),
});
export type SecretKeyRow = z.infer<typeof SecretKeyRowSchema>;

export function newSecretKeyRow(init: Init<SecretKeyRow, "tenant" | "keyVersion" | "wrappedKey" | "nonce">): SecretKeyRow {
  return { createdAt: null, retiredAt: null, ...init };
}
