import { jsonCopy } from "./JsonCopy";

const PLAIN = /^[A-Za-z_./][A-Za-z0-9_ ./()+@-]*$/;
const RESERVED = /^(?:true|false|yes|no|on|off|null|y|n|~)$/i;
const NUMBERLIKE = /^[-+.]?\d/;
const BLOCK_BAD = /[\u0000-\u0008\u000b-\u001f\u007f\u0085\u2028\u2029\ufeff\r]/;

const NEEDS_QUOTE = /[:#\n\r"'`{}[\],&*?|<>=!%@\\]|^\s|\s$/;

export function yamlScalar(value: string): string {
  return value === "" || NEEDS_QUOTE.test(value) ? JSON.stringify(value) : value;
}

function plainString(text: string): string {
  const safe = PLAIN.test(text) && !text.endsWith(" ") && !RESERVED.test(text) && !NUMBERLIKE.test(text);
  return safe ? text : JSON.stringify(text);
}

function blockHeader(text: string): string | null {
  if (!text.includes("\n") || BLOCK_BAD.test(text) || text.startsWith(" ") || text.startsWith("\n") || text.startsWith("\t")) {
    return null;
  }
  const body = text.endsWith("\n") ? text.slice(0, -1) : text;
  if (body.endsWith("\n") || body.split("\n").some((line) => line.startsWith("\t"))) {
    return null;
  }
  return text.endsWith("\n") ? "|" : "|-";
}

function inline(value: unknown): string | null {
  if (value === null) return "null";
  if (typeof value === "boolean") return String(value);
  if (typeof value === "number") return String(value);
  if (typeof value === "string") return blockHeader(value) === null ? plainString(value) : null;
  if (Array.isArray(value)) return value.length === 0 ? "[]" : null;
  if (typeof value === "object" && value !== null) return Object.keys(value).length === 0 ? "{}" : null;
  return "null";
}

function blockLines(text: string, pad: string): string[] {
  const body = text.endsWith("\n") ? text.slice(0, -1) : text;
  return body.split("\n").map((line) => (line === "" ? "" : `${pad}${line}`));
}

function keyOf(key: string): string {
  return /^[A-Za-z_][A-Za-z0-9_.-]*$/.test(key) && !RESERVED.test(key) ? key : JSON.stringify(key);
}

function emit(node: unknown, indent: number): string[] {
  const pad = " ".repeat(indent);
  const out: string[] = [];
  if (Array.isArray(node)) {
    for (const item of node) {
      const flat = inline(item);
      if (flat !== null) {
        out.push(`${pad}- ${flat}`);
      } else if (typeof item === "string") {
        out.push(`${pad}- ${blockHeader(item)}`, ...blockLines(item, `${pad}  `));
      } else {
        const inner = emit(item, indent + 2);
        out.push(`${pad}- ${inner[0]!.slice(indent + 2)}`, ...inner.slice(1));
      }
    }
    return out;
  }
  for (const [key, value] of Object.entries(node as Record<string, unknown>)) {
    const flat = inline(value);
    if (flat !== null) {
      out.push(`${pad}${keyOf(key)}: ${flat}`);
    } else if (typeof value === "string") {
      out.push(`${pad}${keyOf(key)}: ${blockHeader(value)}`, ...blockLines(value, `${pad}  `));
    } else {
      out.push(`${pad}${keyOf(key)}:`, ...emit(value, indent + 2));
    }
  }
  return out;
}

export function yamlText(value: unknown): string {
  const data: unknown = jsonCopy(value ?? null);
  const flat = inline(data);
  if (flat !== null) {
    return flat;
  }
  if (typeof data === "string") {
    return [`${blockHeader(data)}`, ...blockLines(data, "  ")].join("\n");
  }
  return emit(data, 0).join("\n");
}
