import { readFileSync } from "node:fs";
import { join } from "node:path";
import { UI_SDK_DIR_ENV } from "./Template";

const DEFAULT_SDK_INDEX = join(import.meta.dir, "index.ts");

const sdkSource = (): string => readFileSync(process.env[UI_SDK_DIR_ENV] === undefined ? DEFAULT_SDK_INDEX : join(process.env[UI_SDK_DIR_ENV]!, "src", "index.ts"), "utf8");

const withoutComments = (source: string): string => source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");

export function membersOfSdkType(name: string, source: string = sdkSource()): string[] | null {
  const code = withoutComments(source);
  const start = new RegExp(`export type ${name} = \\{`).exec(code);
  if (start === null) {
    return null;
  }
  const members: string[] = [];
  let depth = 1;
  let statement = "";
  const flush = (): void => {
    const found = /^\s*(?:readonly\s+)?([A-Za-z_$][\w$]*)\??\s*[(:<]/.exec(statement);
    if (found?.[1] !== undefined && !members.includes(found[1])) {
      members.push(found[1]);
    }
    statement = "";
  };
  for (let at = start.index + start[0].length; at < code.length && depth > 0; at += 1) {
    const char = code[at] ?? "";
    if ("{([<".includes(char) && !(char === "<" && code[at - 1] === "=")) {
      depth += 1;
    } else if ("})]".includes(char) || (char === ">" && code[at - 1] !== "=" && depth > 1 && statement.includes("<"))) {
      depth -= 1;
    }
    if (depth === 0) {
      break;
    }
    if (depth === 1 && (char === "\n" || char === ";" || char === ",")) {
      flush();
    } else {
      statement += char;
    }
  }
  flush();
  return members;
}

export function sdkExportNames(source: string = sdkSource()): string[] {
  const names = [...withoutComments(source).matchAll(/^export (?:const|function|type|interface) ([A-Za-z_$][\w$]*)/gm)].map((found) => found[1] ?? "");
  return [...new Set(names)].sort();
}

const MISSING_MEMBER = /error TS(?:2339|2551): Property '([^']+)' does not exist on type '([^']+)'/;
const MISSING_EXPORT = /error TS(?:2305|2724): Module '"@agent-harness\/ui-sdk"' has no exported member '([^']+)'/;

export function sdkHint(line: string, source: string = sdkSource()): string | null {
  const member = MISSING_MEMBER.exec(line);
  if (member !== null) {
    const type = /\b(UiPluginApi|UiComposerApi|UiChatApi|UiPaneApi|PluginStore)\b/.exec(member[2] ?? "")?.[1];
    const names = type === undefined ? null : membersOfSdkType(type, source);
    return type === undefined || names === null ? null : `available on ${type}: ${names.join(", ")}`;
  }
  const missing = MISSING_EXPORT.exec(line);
  return missing === null ? null : `available exports of @agent-harness/ui-sdk: ${sdkExportNames(source).join(", ")}`;
}
