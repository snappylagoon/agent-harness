import crypto from "node:crypto";


export const TOKEN_PREFIX = "agha";

export const LAUNCH_TOKEN_ID = "launch";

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

export function newApiToken(): { readonly token: string; readonly id: string; readonly secret: string } {
  let id = newTokenId();
  while (id === LAUNCH_TOKEN_ID) {
    id = newTokenId();
  }
  const secret = crypto.randomBytes(SECRET_BYTES).toString("base64url");
  return { token: `${TOKEN_PREFIX}_${id}_${secret}`, id, secret };
}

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

export function hashTokenSecret(secret: string, pepper: string): string {
  return crypto.createHmac("sha256", pepper).update(secret).digest("hex");
}

export function constantTimeEqual(a: string, b: string): boolean {
  const left = crypto.createHash("sha256").update(a).digest();
  const right = crypto.createHash("sha256").update(b).digest();
  return crypto.timingSafeEqual(left, right);
}

export function verifyTokenSecret(secret: string, pepper: string, expected: string): boolean {
  const actual = Buffer.from(hashTokenSecret(secret, pepper), "hex");
  const wellFormed = HASH_PATTERN.test(expected);
  const wanted = wellFormed ? Buffer.from(expected, "hex") : Buffer.alloc(actual.length);
  return crypto.timingSafeEqual(actual, wanted) && wellFormed;
}

export function hashStaticToken(token: string, pepper: string): string {
  const parsed = parseApiToken(token);
  if (parsed === null) {
    throw new Error("not an API token: expected agha_<id>_<secret>");
  }
  return `${STATIC_HASH_PREFIX}${hashTokenSecret(parsed.secret, pepper)}`;
}

export function parseStaticHash(line: string): string | null {
  const hex = line.startsWith(STATIC_HASH_PREFIX) ? line.slice(STATIC_HASH_PREFIX.length) : "";
  return HASH_PATTERN.test(hex) ? hex : null;
}
