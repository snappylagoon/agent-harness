// The small part of YAML the app reads and writes with no YAML library (the demo world's agent files, and the front matter of a prompt command; the app depends on the client
// SDK only): block maps, block lists, `|` text blocks, flow lists (`[a, b]`) and flow maps (`{ name: x }`), quoted and plain scalars, and comments. The
// engine reads real YAML; this is the app's own subset. A text it cannot read throws an `Error` that names the line.

type Json = unknown;

const indentOf = (line: string): number => line.length - line.trimStart().length;

/** A plain or quoted scalar of YAML as a value. */
function scalar(text: string): Json {
  const value = text.trim();
  if (value === "" || value === "null" || value === "~") {
    return null;
  }
  if (value === "true" || value === "false") {
    return value === "true";
  }
  if (/^-?\d+(\.\d+)?$/.test(value)) {
    return Number(value);
  }
  if (value.startsWith("\"")) {
    return JSON.parse(value.replace(/\s+#.*$/, "")) as Json;
  }
  if (value.startsWith("'")) {
    return value.slice(1, value.lastIndexOf("'")).replaceAll("''", "'");
  }
  if (value.startsWith("[")) {
    const inner = value.slice(1, value.lastIndexOf("]")).trim();
    return inner === "" ? [] : splitFlow(inner).map(scalar);
  }
  if (value.startsWith("{")) {
    const inner = value.slice(1, value.lastIndexOf("}")).trim();
    const out: Record<string, Json> = {};
    for (const part of inner === "" ? [] : splitFlow(inner)) {
      const at = part.indexOf(":");
      if (at < 0) {
        throw new Error(`not a key: ${part}`);
      }
      out[part.slice(0, at).trim()] = scalar(part.slice(at + 1));
    }
    return out;
  }
  return value.replace(/\s+#.*$/, "");
}

/** The parts of a flow collection, split at the commas that are not inside quotes. */
function splitFlow(text: string): string[] {
  const parts: string[] = [];
  let quote = "";
  let current = "";
  for (const char of text) {
    if (quote !== "") {
      quote = char === quote ? "" : quote;
    } else if (char === "\"" || char === "'") {
      quote = char;
    } else if (char === ",") {
      parts.push(current);
      current = "";
      continue;
    }
    current += char;
  }
  return [...parts, current].filter((part) => part.trim() !== "");
}

export function parseYaml(text: string): Json {
  const raw = text.replaceAll("\r\n", "\n").split("\n");
  let at = 0;
  const skip = (): void => {
    while (at < raw.length && (raw[at]!.trim() === "" || raw[at]!.trim().startsWith("#"))) {
      at += 1;
    }
  };
  const KEY = /^([^\s:#'"[{-][^:]*|"[^"]*"|'[^']*'):(?:\s+(.*))?$/;

  const block = (): Json => {
    skip();
    if (at >= raw.length) {
      return null;
    }
    const first = raw[at]!;
    return first.trim().startsWith("- ") || first.trim() === "-" ? sequence(indentOf(first)) : mapping(indentOf(first));
  };

  const textBlock = (indent: number): string => {
    const lines: string[] = [];
    while (at < raw.length && (raw[at]!.trim() === "" || indentOf(raw[at]!) > indent)) {
      lines.push(raw[at]!);
      at += 1;
    }
    const base = Math.min(...lines.filter((line) => line.trim() !== "").map(indentOf));
    return lines.map((line) => line.slice(Math.min(base, line.length))).join("\n").trimEnd();
  };

  const value = (rest: string | undefined, indent: number): Json => {
    if (rest === undefined || rest === "") {
      skip();
      const next = raw[at];
      return next !== undefined && (indentOf(next) > indent || (indentOf(next) === indent && next.trim().startsWith("- "))) ? block() : null;
    }
    return /^[|>][+-]?$/.test(rest.trim()) ? textBlock(indent) : scalar(rest);
  };

  const mapping = (indent: number): Record<string, Json> => {
    const out: Record<string, Json> = {};
    for (;;) {
      skip();
      if (at >= raw.length || indentOf(raw[at]!) < indent) {
        return out;
      }
      const line = raw[at]!;
      if (indentOf(line) > indent) {
        throw new Error(`line ${at + 1}: unexpected indentation`);
      }
      const found = KEY.exec(line.trim());
      if (found === null) {
        throw new Error(`line ${at + 1}: expected "key: value"`);
      }
      at += 1;
      out[found[1]!.replace(/^["']|["']$/g, "")] = value(found[2], indent);
    }
  };

  const sequence = (indent: number): Json[] => {
    const out: Json[] = [];
    for (;;) {
      skip();
      if (at >= raw.length || indentOf(raw[at]!) !== indent || !(raw[at]!.trim().startsWith("- ") || raw[at]!.trim() === "-")) {
        return out;
      }
      const item = raw[at]!.trim().slice(1).trim();
      if (item !== "" && KEY.test(item) && !item.startsWith("[") && !item.startsWith("{")) {
        raw[at] = `${" ".repeat(indent + 2)}${item}`;
        out.push(mapping(indent + 2));
      } else {
        at += 1;
        out.push(item === "" ? block() : scalar(item));
      }
    }
  };

  const result = block();
  skip();
  if (at < raw.length) {
    throw new Error(`line ${at + 1}: unexpected text`);
  }
  return result;
}

const PLAIN = /^[A-Za-z0-9_./][A-Za-z0-9_./ -]*$/;
const asScalar = (value: Json): string =>
  typeof value === "string" && PLAIN.test(value) && !/^(true|false|null|~|-?\d+(\.\d+)?)$/.test(value) && value === value.trim() && !value.includes(": ") ? value : JSON.stringify(value);

/** A value as the lines of YAML under `key`, indented by `indent`. */
function entry(key: string, value: Json, indent: number): string[] {
  const pad = " ".repeat(indent);
  if (typeof value === "string" && value.includes("\n")) {
    return [`${pad}${key}: |`, ...value.split("\n").map((line) => (line === "" ? "" : `${pad}  ${line}`))];
  }
  if (Array.isArray(value)) {
    if (value.every((item) => typeof item !== "object" || item === null)) {
      return [`${pad}${key}: [${value.map(asScalar).join(", ")}]`];
    }
    return [
      `${pad}${key}:`,
      ...value.flatMap((item) => {
        if (typeof item !== "object" || item === null) {
          return [`${pad}  - ${asScalar(item)}`];
        }
        const [first, ...rest] = Object.entries(item as Record<string, Json>).flatMap(([name, inner]) => entry(name, inner, indent + 4));
        return [`${pad}  - ${(first ?? "").trimStart()}`, ...rest];
      }),
    ];
  }
  if (typeof value === "object" && value !== null) {
    return [`${pad}${key}:`, ...Object.entries(value as Record<string, Json>).flatMap(([name, inner]) => entry(name, inner, indent + 2))];
  }
  return [`${pad}${key}: ${asScalar(value)}`];
}

export const toYaml = (value: Record<string, Json>): string => `${Object.entries(value).flatMap(([key, inner]) => entry(key, inner, 0)).join("\n")}\n`;
