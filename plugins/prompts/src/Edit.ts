import { existsSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

import type { PromptOperation } from "./Defaults";
import { builtinPrompt, isPromptOperation, PROMPT_OPERATIONS } from "./Defaults";
import { checkPrompt, parsePromptFile, promptFileText } from "./Format";
import { writeFileAtomic } from "./WriteFile";


export function knownPrompt(id: string): PromptOperation | null {
  return isPromptOperation(id) && builtinPrompt(id) !== null ? id : null;
}

export const editablePrompts = (): readonly PromptOperation[] => PROMPT_OPERATIONS.filter((id) => builtinPrompt(id) !== null);

export function refusalOf(id: PromptOperation, text: string): string | null {
  try {
    checkPrompt(id, parsePromptFile(text));
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

export const promptPath = (folder: string, id: string): string => join(folder, `${id}.md`);

export function readOverride(folder: string, id: PromptOperation): string | null {
  const path = promptPath(folder, id);
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

export function fileTextOf(folder: string, id: PromptOperation): string {
  const text = readOverride(folder, id);
  if (text !== null) {
    return text;
  }
  const builtin = builtinPrompt(id);
  if (builtin === null) {
    throw new Error(`'${id}' has no built-in prompt in this build`);
  }
  return promptFileText(builtin);
}

export function promptSnapshot(_id: string, text: string): Record<string, unknown> {
  try {
    const spec = parsePromptFile(text);
    return {
      fileText: text,
      template: spec.template,
      description: spec.description ?? "",
      parameters: (spec.parameters ?? []).map((one) => ({ name: one.name, required: one.required ?? false, description: one.description ?? "" })),
    };
  } catch {
    return { fileText: text, template: "", description: "", parameters: [] };
  }
}

const OWN_WRITES_KEY = Symbol.for("agent-harness.plugin-prompts.own-writes");
const OWN_WRITES: Map<string, { readonly text: string; readonly at: number }> = ((globalThis as Record<symbol, unknown>)[OWN_WRITES_KEY] ??= new Map()) as Map<string, { readonly text: string; readonly at: number }>;
const OWN_WRITE_MS = 10_000;

export function takeOwnWrite(path: string, text: string, now: number = Date.now()): boolean {
  const key = resolve(path);
  const own = OWN_WRITES.get(key);
  if (own === undefined || own.text !== text || now - own.at >= OWN_WRITE_MS) {
    return false;
  }
  OWN_WRITES.delete(key);
  return true;
}

export function writeOverride(folder: string, id: PromptOperation, text: string): string | null {
  const why = refusalOf(id, text);
  if (why === null) {
    const path = promptPath(folder, id);
    writeFileAtomic(path, text);
    OWN_WRITES.set(resolve(path), { text, at: Date.now() });
  }
  return why;
}

export function removeOverride(folder: string, id: PromptOperation): void {
  rmSync(promptPath(folder, id), { force: true });
}
