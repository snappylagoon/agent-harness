import type { ISecretRedactor } from "@agent-harness/sessions/secrets/SecretStore";

/** A value shorter than this is a misconfiguration, not a secret: scrubbing it would also eat ordinary words. */
export const MIN_SECRET_LENGTH = 8;

/** Digits only are refused below this length (a PIN or an id, not a key). */
export const MIN_DIGITS_ONLY_LENGTH = 12;

/** Values that stand for "no real value" in a template or a quick test; lower case. */
const PLACEHOLDERS: ReadonlySet<string> = new Set([
  "password",
  "passw0rd",
  "changeme",
  "change-me",
  "secret",
  "mysecret",
  "mypassword",
  "password1",
  "password123",
  "12345678",
  "123456789",
  "qwertyui",
  "qwerty123",
  "letmein1",
  "example",
  "placeholder",
  "your-api-key",
  "your_api_key",
  "yourapikey",
  "api-key-here",
  "undefined",
  "null-value",
  "redacted",
]);

/** Why a value is not a secret worth scrubbing, or null when it is one. */
export function weakness(value: string): "too_short" | "too_plain" | null {
  if (value.length < MIN_SECRET_LENGTH) {
    return "too_short";
  }
  if (new Set(value).size === 1) {
    return "too_plain";
  }
  if (/^\d+$/.test(value) && value.length < MIN_DIGITS_ONLY_LENGTH) {
    return "too_plain";
  }
  return PLACEHOLDERS.has(value.toLowerCase()) ? "too_plain" : null;
}

function escapeRegExp(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/** The value and the cheap transformations of it that a log line or a URL shows: base64 (padded or not, URL-safe or not), percent-encoding and JSON string escaping. */
function forms(value: string): readonly string[] {
  const base64 = Buffer.from(value, "utf8").toString("base64");
  const out = new Set<string>([
    value,
    base64,
    base64.replace(/=+$/, ""),
    base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
    encodeURIComponent(value),
    // as it reads inside a JSON string (a trace line): quotes, backslashes and control characters escaped
    JSON.stringify(value).slice(1, -1),
  ]);
  return [...out];
}

/**
 * The per-process registry of secret values (`ISecretRedactor`). `register` remembers a value under a name, with its base64 and
 * percent-encoded forms; `scrub` replaces each with `[secret:<name>]`, the longest first so a value that contains another is
 * replaced whole. The matcher is rebuilt once when the set changed, not per call.
 *
 * Best effort: it catches the values it has seen, whole, and their simple encodings. A secret a tool transformed in any other way
 * (split, hashed, reversed, a substring) is not caught; the defence is not putting secrets where a model or a tool can read them.
 */
export class SecretRedactor implements ISecretRedactor {
  private readonly names = new Map<string, string>();

  private matcher: RegExp | null = null;

  private dirty = false;

  register(name: string, value: string): boolean {
    if (weakness(value) !== null) {
      return false;
    }
    for (const form of forms(value)) {
      if (!this.names.has(form)) {
        this.names.set(form, name);
        this.dirty = true;
      }
    }
    return true;
  }

  /** How many distinct strings are scrubbed (values and their encodings). */
  get size(): number {
    return this.names.size;
  }

  scrub(text: string): string {
    if (this.names.size === 0 || text === "") {
      return text;
    }
    if (this.dirty || this.matcher === null) {
      const longestFirst = [...this.names.keys()].sort((a, b) => b.length - a.length || (a < b ? -1 : 1));
      this.matcher = new RegExp(longestFirst.map(escapeRegExp).join("|"), "g");
      this.dirty = false;
    }
    return text.replace(this.matcher, (found) => `[secret:${this.names.get(found) ?? "?"}]`);
  }
}
