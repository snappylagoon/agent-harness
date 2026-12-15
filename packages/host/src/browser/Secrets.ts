import { AiErrorCode } from "@agent-harness/core";

const NAME = /^[A-Za-z0-9_.-]{1,64}$/;
const TOKEN = /\{\{secret:([^{}]*)\}\}/g;
export const secretPlaceholder = (name: string): string => `{{secret:${name}}}`;
/** Typed refusal carrying an existing AiErrorCode, read by the tool catch path. */
export class SecretPlaceholderError extends Error {
  readonly code = AiErrorCode.InvalidInput;
  constructor(readonly secretName: string) { super("unknown secret placeholder"); }
}
/** Per-session, memory-only secret store. Values are never persisted; the model, logs and action records see only the placeholder token. */
export class SecretPlaceholders {
  private readonly values = new Map<string, string>();
  /** Registers a secret and returns the placeholder the model may use. */
  register(name: string, value: string): string {
    if (!NAME.test(name) || value.length === 0) throw new SecretPlaceholderError(name);
    this.values.set(name, value);
    return secretPlaceholder(name);
  }
  /** Names of every token in the text that is not registered. */
  unknown(text: string): string[] { return [...text.matchAll(TOKEN)].map(match => match[1]!).filter(name => !this.values.has(name)); }
  /** Replaces known tokens with real values; only call at the moment of dispatch to the relay. Unknown tokens are refused. */
  resolve(text: string): string {
    const missing = this.unknown(text);
    if (missing.length > 0) throw new SecretPlaceholderError(missing[0]!);
    return text.replace(TOKEN, (_all, name: string) => this.values.get(name)!);
  }
  /** Replaces every occurrence of a registered value, and its JSON-escaped, URL-encoded and base64 forms, with its placeholder. */
  redact(text: string): string {
    const forms: [string, string][] = [];
    for (const [name, value] of this.values) {
      const token = secretPlaceholder(name);
      for (const form of new Set([value, JSON.stringify(value).slice(1, -1), encodeURIComponent(value), Buffer.from(value).toString("base64")])) if (form.length > 0) forms.push([form, token]);
    }
    forms.sort((a, b) => b[0].length - a[0].length);
    return forms.reduce((out, [form, token]) => out.replaceAll(form, token), text);
  }
  clear(): void { this.values.clear(); }
}
