
export type DecisionParse = "json" | "fence" | "embedded";

export type DecisionJsonReading =
  | { readonly ok: true; readonly value: Record<string, unknown>; readonly parse: DecisionParse }
  | { readonly ok: false; readonly reason: string };

const THINK_BLOCK = /<think>[\s\S]*?<\/think>/gi;
const FENCE = /```[A-Za-z0-9_-]*[ \t]*\r?\n?([\s\S]*?)```/g;

type Parsed = { readonly value: Record<string, unknown> } | { readonly refusal: string } | null;

function parseObject(text: string): Parsed {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return null;
  }
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return { refusal: "the JSON is not an object" };
  }
  return { value: value as Record<string, unknown> };
}

function balancedEnd(text: string, start: number): number {
  let depth = 0;
  let inString = false;
  for (let at = start; at < text.length; at += 1) {
    const char = text[at];
    if (inString) {
      if (char === "\\") {
        at += 1;
      } else if (char === '"') {
        inString = false;
      }
    } else if (char === '"') {
      inString = true;
    } else if (char === "{") {
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        return at + 1;
      }
    }
  }
  return -1;
}

export function readDecisionJson(text: string): DecisionJsonReading {
  const cleaned = text.replace(THINK_BLOCK, "").trim();
  if (cleaned === "") {
    return { ok: false, reason: "the reply is empty" };
  }
  let refusal: string | null = null;
  const attempt = (candidate: string, parse: DecisionParse): DecisionJsonReading | null => {
    const parsed = parseObject(candidate.trim());
    if (parsed === null) {
      return null;
    }
    if ("refusal" in parsed) {
      refusal ??= parsed.refusal;
      return null;
    }
    return { ok: true, value: parsed.value, parse };
  };

  const whole = attempt(cleaned, "json");
  if (whole !== null) {
    return whole;
  }
  for (const match of cleaned.matchAll(FENCE)) {
    const fenced = attempt(match[1] ?? "", "fence");
    if (fenced !== null) {
      return fenced;
    }
  }
  for (let at = cleaned.indexOf("{"); at !== -1; at = cleaned.indexOf("{", at + 1)) {
    const end = balancedEnd(cleaned, at);
    if (end !== -1) {
      const embedded = attempt(cleaned.slice(at, end), "embedded");
      if (embedded !== null) {
        return embedded;
      }
    }
  }
  return { ok: false, reason: refusal ?? "the text holds no JSON object" };
}
