import { AiErrorCode } from "@agent-harness/core";
import { SecretError } from "@agent-harness/sessions/secrets/SecretStore";


export const b64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString("base64");

export const fromB64 = (text: string): Uint8Array<ArrayBuffer> => new Uint8Array(Buffer.from(text, "base64"));

export const utf8 = (text: string): Uint8Array<ArrayBuffer> => new TextEncoder().encode(text);

export const fromUtf8 = (bytes: Uint8Array): string => new TextDecoder().decode(bytes);

export const KEY_BYTES = 32;

export type KeyMaterial = string | Uint8Array;

export function keyBytes(material: KeyMaterial | null | undefined, what: string): Uint8Array<ArrayBuffer> {
  let bytes: Uint8Array<ArrayBuffer> | null = null;
  if (material instanceof Uint8Array) {
    bytes = new Uint8Array(material);
  } else if (typeof material === "string") {
    const text = material.trim();
    if (/^[0-9a-fA-F]{64}$/.test(text)) {
      bytes = new Uint8Array(Buffer.from(text, "hex"));
    } else if (/^[A-Za-z0-9+/_-]+={0,2}$/.test(text)) {
      bytes = new Uint8Array(Buffer.from(text.replaceAll("-", "+").replaceAll("_", "/"), "base64"));
    }
  }
  if (bytes === null || bytes.byteLength !== KEY_BYTES) {
    throw new SecretError(AiErrorCode.SecretStoreUnavailable, `the ${what} is missing or is not ${KEY_BYTES} bytes (hex or base64)`);
  }
  return bytes;
}
