import { z } from "zod";
import { newId } from "@agent-harness/core/Authoring";
import type { Init } from "./Init";


export const SecretScope = {
  Tenant: "tenant",
  User: "user",
} as const;
export type SecretScope = (typeof SecretScope)[keyof typeof SecretScope];

export const SecretRowSchema = z.object({
  id: z.string().min(1),
  tenant: z.string().min(1),
  scope: z.enum([SecretScope.Tenant, SecretScope.User]),
  ownerId: z.string().min(1),
  name: z.string().min(1),
  ciphertext: z.string().min(1),
  nonce: z.string().min(1),
  keyVersion: z.number().int().positive(),
  createdBy: z.string().min(1),
  createdAt: z.date().nullable(),
  rotatedAt: z.date().nullable(),
  lastUsedAt: z.date().nullable(),
});
export type SecretRow = z.infer<typeof SecretRowSchema>;

export type SecretMeta = Omit<SecretRow, "ciphertext" | "nonce">;

export function newSecretRow(init: Init<SecretRow, "tenant" | "scope" | "ownerId" | "name" | "ciphertext" | "nonce" | "keyVersion" | "createdBy">): SecretRow {
  return { id: newId(), createdAt: null, rotatedAt: null, lastUsedAt: null, ...init };
}

export const SecretKeyRowSchema = z.object({
  tenant: z.string().min(1),
  keyVersion: z.number().int().positive(),
  wrappedKey: z.string().min(1),
  nonce: z.string().min(1),
  createdAt: z.date().nullable(),
  retiredAt: z.date().nullable(),
});
export type SecretKeyRow = z.infer<typeof SecretKeyRowSchema>;

export function newSecretKeyRow(init: Init<SecretKeyRow, "tenant" | "keyVersion" | "wrappedKey" | "nonce">): SecretKeyRow {
  return { createdAt: null, retiredAt: null, ...init };
}
