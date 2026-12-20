import { AiErrorCode } from "@agent-harness/core";
import { SecretError } from "@agent-harness/sessions/secrets/SecretStore";
import { b64, fromB64, utf8 } from "./Encoding";


const NONCE_BYTES = 12;

export type Sealed = { readonly ciphertext: string; readonly nonce: string };

export async function importAesKey(raw: Uint8Array<ArrayBuffer>): Promise<CryptoKey> {
  return await crypto.subtle.importKey("raw", raw, { name: "AES-GCM" }, false, ["encrypt", "decrypt"]);
}

export async function seal(key: CryptoKey, plain: Uint8Array<ArrayBuffer>, aad: string): Promise<Sealed> {
  const nonce = crypto.getRandomValues(new Uint8Array(NONCE_BYTES));
  const sealed = await crypto.subtle.encrypt({ name: "AES-GCM", iv: nonce, additionalData: utf8(aad) }, key, plain);
  return { ciphertext: b64(new Uint8Array(sealed)), nonce: b64(nonce) };
}

export async function open(key: CryptoKey, sealed: Sealed, aad: string): Promise<Uint8Array<ArrayBuffer>> {
  try {
    const plain = await crypto.subtle.decrypt({ name: "AES-GCM", iv: fromB64(sealed.nonce), additionalData: utf8(aad) }, key, fromB64(sealed.ciphertext));
    return new Uint8Array(plain);
  } catch {
    throw new SecretError(AiErrorCode.SecretStoreUnavailable, "a stored secret or key failed authentication: wrong key, or the row was changed or moved");
  }
}

export const secretAad = (tenant: string, scope: string, ownerId: string, name: string, keyVersion: number): string =>
  `${tenant}|${scope}|${ownerId}|${name}|${keyVersion}`;

export const keyAad = (tenant: string, keyVersion: number): string => `${tenant}|${keyVersion}`;
