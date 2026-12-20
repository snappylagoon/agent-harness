import { weakness } from "./Redactor";


export type PatternKind =
  | "private_key"
  | "aws_access_key"
  | "github_token"
  | "gitlab_token"
  | "slack_token"
  | "anthropic_key"
  | "openrouter_key"
  | "openai_key"
  | "stripe_key"
  | "google_api_key"
  | "npm_token"
  | "jwt"
  | "bearer"
  | "url_password"
  | "named_value";

export type PatternScrub = {
  readonly text: string;
  readonly found: Readonly<Partial<Record<PatternKind, number>>>;
};

const mark = (kind: PatternKind): string => `[secret:detected:${kind}]`;

const WHOLE: readonly (readonly [PatternKind, RegExp])[] = [
  ["private_key", /-----BEGIN [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----[\s\S]*?(?:-----END [A-Z0-9 ]*PRIVATE KEY(?: BLOCK)?-----|$)/g],
  ["aws_access_key", /\b(?:AKIA|ASIA|AGPA|AIDA|AROA|ANPA|ANVA|AIPA)[A-Z0-9]{16}\b/g],
  ["github_token", /\b(?:gh[pousr]_[A-Za-z0-9]{30,}|github_pat_[A-Za-z0-9_]{22,})\b/g],
  ["gitlab_token", /\bglpat-[A-Za-z0-9_-]{20,}/g],
  ["slack_token", /\bxox[abposr]-[A-Za-z0-9-]{10,}/g],
  ["anthropic_key", /\bsk-ant-[A-Za-z0-9_-]{20,}/g],
  ["openrouter_key", /\bsk-or-v1-[A-Za-z0-9]{20,}/g],
  ["openai_key", /\bsk-(?:proj-|svcacct-)?[A-Za-z0-9_-]{32,}/g],
  ["stripe_key", /\b[sr]k_(?:live|test)_[A-Za-z0-9]{16,}/g],
  ["google_api_key", /\bAIza[0-9A-Za-z_-]{35}\b/g],
  ["npm_token", /\bnpm_[A-Za-z0-9]{36}\b/g],
  ["jwt", /\beyJ[A-Za-z0-9_-]{8,}\.eyJ[A-Za-z0-9_-]{8,}\.[A-Za-z0-9_-]{8,}/g],
];

const BEARER = /(\bauthorization["']?\s*[:=]\s*["']?(?:bearer|basic|token)\s+)[A-Za-z0-9._~+/=-]{12,}/gi;

const URL_PASSWORD = /(\b[a-z][a-z0-9+.-]*:\/\/[^\s:/?#@]+:)[^\s@/?#]{3,}(?=@)/gi;

const SECRET_NAME = "[A-Za-z0-9_.-]*(?:secret|token|passw(?:or)?d|api[_-]?key|apikey|access[_-]?key|private[_-]?key|credential)[A-Za-z0-9_.-]*";
const NAMED = new RegExp(`(?<![\\[\\w.-])(["']?${SECRET_NAME}["']?\\s*[:=]\\s*["']?)([^\\s"',;\\]})]{8,})`, "gi");

function replaceCounted(text: string, pattern: RegExp, replacement: (match: string, ...groups: string[]) => string, kind: PatternKind, found: Partial<Record<PatternKind, number>>): string {
  return text.replace(pattern, (...args: unknown[]) => {
    const match = String(args[0]);
    const groups = args.slice(1).filter((value): value is string => typeof value === "string");
    const replaced = replacement(match, ...groups);
    if (replaced !== match) {
      found[kind] = (found[kind] ?? 0) + 1;
    }
    return replaced;
  });
}

export function scrubPatterns(text: string): PatternScrub {
  const found: Partial<Record<PatternKind, number>> = {};
  let out = text;
  for (const [kind, pattern] of WHOLE) {
    out = replaceCounted(out, pattern, () => mark(kind), kind, found);
  }
  out = replaceCounted(out, BEARER, (_all, head) => `${head}${mark("bearer")}`, "bearer", found);
  out = replaceCounted(out, URL_PASSWORD, (_all, head) => `${head}${mark("url_password")}`, "url_password", found);
  out = replaceCounted(
    out,
    NAMED,
    (all, head, value) => (value.startsWith("[secret:") || weakness(value) !== null ? all : `${head}${mark("named_value")}`),
    "named_value",
    found,
  );
  return { text: out, found };
}

export function countFound(found: PatternScrub["found"]): number {
  return Object.values(found).reduce<number>((sum, count) => sum + (count ?? 0), 0);
}
