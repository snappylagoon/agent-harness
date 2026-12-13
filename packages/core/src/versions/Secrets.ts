// What a version snapshot may hold: never a secret value. Pure helpers; the name heuristic mirrors the MCP manager's (it is not imported: this package
// does not depend on a plugin).
import { MCP_HEADER_ALLOWLIST, REDACTED } from "./Names";

const SECRET_NAME = /authorization|token|key|secret|password|cookie|credential/i;
const REFERENCE = /^secret:[a-z][a-z0-9_-]*:.+$/;
// A `name: value`, `name=value` or `"name": "value"` pair whose name looks secret.
const PAIR = /(["']?[\w.-]*(?:authorization|token|key|secret|password|cookie|credential)[\w.-]*["']?\s*[:=]\s*)(["']?)([^\s"',;]+)(["']?)/gi;
const BEARER = /\b(Bearer\s+)([^\s"']+)/g;
const TOKEN = /[A-Za-z0-9_\-+/=]{24,}/g;

export type Scrubbed = { readonly text: string; readonly redacted: boolean };

/** A secret reference (`secret:<scheme>:<name>`), alone or after `Bearer `. */
export const isSecretReference = (value: string): boolean => REFERENCE.test(value.replace(/^Bearer\s+/i, "").trim());

const entropyOf = (value: string): number => {
  const counts = new Map<string, number>();
  for (const ch of value) {
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  let bits = 0;
  for (const count of counts.values()) {
    const p = count / value.length;
    bits -= p * Math.log2(p);
  }
  return bits;
};

/** Whether a string is a long run of mixed characters that reads as a credential (not a word, a slug or a path). */
export function looksLikeToken(value: string): boolean {
  if (value.length < 24 || !/^[A-Za-z0-9_\-+/=.]+$/.test(value) || isSecretReference(value)) {
    return false;
  }
  const classes = [/[a-z]/, /[A-Z]/, /\d/].filter((pattern) => pattern.test(value)).length;
  return classes >= 2 && entropyOf(value) >= 3.5;
}

/** `text` with each literal secret value replaced by `<redacted>`; a `secret:<scheme>:<name>` reference stays as written. */
export function scrubText(text: string): Scrubbed {
  let redacted = false;
  const mark = (): string => {
    redacted = true;
    return REDACTED;
  };
  const keep = (value: string): boolean => isSecretReference(value) || value === REDACTED;
  let out = text.replace(PAIR, (whole, head: string, open: string, value: string, close: string) => (keep(value) ? whole : `${head}${open}${mark()}${close}`));
  out = out.replace(BEARER, (whole, head: string, value: string) => (keep(value) ? whole : `${head}${mark()}`));
  out = out.replace(TOKEN, (value) => (looksLikeToken(value) ? mark() : value));
  return { text: out, redacted };
}

/** An environment variable of an MCP server: kept when it is a reference, else redacted. */
export function scrubMcpEnvValue(value: string): Scrubbed {
  return isSecretReference(value) ? { text: value, redacted: false } : { text: REDACTED, redacted: true };
}

const ALLOWED = new Set(MCP_HEADER_ALLOWLIST.map((name) => name.toLowerCase()));

/** The headers of an MCP server: a value stays only when it is a secret reference or the header is on the allowlist. */
export function scrubMcpHeaders(headers: Readonly<Record<string, string>>): { readonly headers: Record<string, string>; readonly redacted: boolean } {
  const out: Record<string, string> = {};
  let redacted = false;
  for (const [name, value] of Object.entries(headers)) {
    if (isSecretReference(value) || (ALLOWED.has(name.toLowerCase()) && !SECRET_NAME.test(name))) {
      out[name] = value;
    } else {
      out[name] = REDACTED;
      redacted = true;
    }
  }
  return { headers: out, redacted };
}

/** An MCP server URL without userinfo, query and fragment. */
export function scrubUrl(url: string): Scrubbed {
  try {
    const parsed = new URL(url);
    const clean = `${parsed.protocol}//${parsed.host}${parsed.pathname}`;
    return { text: clean, redacted: parsed.username !== "" || parsed.password !== "" || parsed.search !== "" || parsed.hash !== "" };
  } catch {
    return scrubText(url);
  }
}
