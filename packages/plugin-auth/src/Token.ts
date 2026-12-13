import crypto from "node:crypto";

/**
 * The token format and its keyed hash (docs/AUTH.md).
 *
 * A token is `agha_<id>_<secret>`: `id` is 12 random letters and digits (public: it is what a list shows and what the lookup
 * uses), `secret` is 32 random bytes in base64url (43 characters). Only a keyed hash of the secret is ever stored:
 * `HMAC-SHA-256(secret, pepper)` in hex, where the pepper is kept outside the database.
 */

export const TOKEN_PREFIX = "agha";

/** The id of the per-launch token of the desktop sidecar: reserved, never given to a stored token. */
export const LAUNCH_TOKEN_ID = "launch";

/** The version tag of a static row's hash line: `hmac:v1:<hex>`. */
export const STATIC_HASH_PREFIX = "hmac:v1:";

const ID_LENGTH = 12;
const ID_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";
const SECRET_BYTES = 32;
const SECRET_PATTERN = /^[A-Za-z0-9_-]{43}$/;
const LAUNCH_SECRET_PATTERN = /^[A-Za-z0-9_-]{16,128}$/;
const ID_PATTERN = /^[A-Za-z0-9]{12}$/;
const HASH_PATTERN = /^[0-9a-f]{64}$/;

export type ParsedApiToken = { readonly id: string; readonly secret: string };

function newTokenId(): string {
  let id = "";
  for (let i = 0; i < ID_LENGTH; i += 1) {
    id += ID_ALPHABET[crypto.randomInt(ID_ALPHABET.length)];
  }
  return id;
}

/** A new token and its parts: show `token` once, keep `id`, hash `secret`. */
export function newApiToken(): { readonly token: string; readonly id: string; readonly secret: string } {
  let id = newTokenId();
  while (id === LAUNCH_TOKEN_ID) {
    id = newTokenId();
  }
  const secret = crypto.randomBytes(SECRET_BYTES).toString("base64url");
  return { token: `${TOKEN_PREFIX}_${id}_${secret}`, id, secret };
}

/** The id and secret of a token, or null when the shape is wrong (never a throw: a caller may send anything). */
export function parseApiToken(text: string): ParsedApiToken | null {
  if (typeof text !== "string" || !text.startsWith(`${TOKEN_PREFIX}_`)) {
    return null;
  }
  const rest = text.slice(TOKEN_PREFIX.length + 1);
  const split = rest.indexOf("_");
  if (split < 0) {
    return null;
  }
  const id = rest.slice(0, split);
  const secret = rest.slice(split + 1);
  const shaped = id === LAUNCH_TOKEN_ID ? LAUNCH_SECRET_PATTERN.test(secret) : ID_PATTERN.test(id) && SECRET_PATTERN.test(secret);
  return shaped ? { id, secret } : null;
}

/** `HMAC-SHA-256(secret, pepper)` in lowercase hex. */
export function hashTokenSecret(secret: string, pepper: string): string {
  return crypto.createHmac("sha256", pepper).update(secret).digest("hex");
}

/**
 * Whether two strings are equal, in time that does not depend on where they differ: both are hashed to the same length first
 * (`timingSafeEqual` needs equal lengths), so a length difference leaks nothing either.
 */
export function constantTimeEqual(a: string, b: string): boolean {
  const left = crypto.createHash("sha256").update(a).digest();
  const right = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(left, right);
}

/** Whether `secret` under `pepper` has the hash `expected` (hex): a constant-time compare of two equal-length digests. */
export function verifyTokenSecret(secret: string, pepper: string, expected: string): boolean {
  const actual = Buffer.from(hashTokenSecret(secret, pepper), "hex");
  const wellFormed = HASH_PATTERN.test(expected);
  const wanted = wellFormed ? Buffer.from(expected, "hex") : Buffer.alloc(actual.length);
  return crypto.timingSafeEqual(actual, wanted) && wellFormed;
}

/** The line a static row carries for a token: `hmac:v1:<hex>` (a future CLI command prints it). Throws for text that is not a token. */
export function hashStaticToken(token: string, pepper: string): string {
  const parsed = parseApiToken(token);
  if (parsed === null) {
    throw new Error("not an API token: expected agha_<id>_<secret>");
  }
  return `${STATIC_HASH_PREFIX}${hashTokenSecret(parsed.secret, pepper)}`;
}

/** The hex of a static row's hash line, or null when it is not one. */
export function parseStaticHash(line: string): string | null {
  const hex = line.startsWith(STATIC_HASH_PREFIX) ? line.slice(STATIC_HASH_PREFIX.length) : "";
  return HASH_PATTERN.test(hex) ? hex : null;
}
