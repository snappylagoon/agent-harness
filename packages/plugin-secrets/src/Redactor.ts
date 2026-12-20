import type { ISecretRedactor } from "@agent-harness/sessions/secrets/SecretStore";

export const MIN_SECRET_LENGTH = 8;

export const MIN_DIGITS_ONLY_LENGTH = 12;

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

function forms(value: string): readonly string[] {
  const base64 = Buffer.from(value, "utf8").toString("base64");
  const out = new Set<string>([
    value,
    base64,
    base64.replace(/=+$/, ""),
    base64.replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, ""),
    encodeURIComponent(value),
    JSON.stringify(value).slice(1, -1),
  ]);
  return [...out];
}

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
