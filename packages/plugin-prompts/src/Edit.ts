import { existsSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";

import type { PromptOperation } from "./Defaults";
import { builtinPrompt, isPromptOperation, PROMPT_OPERATIONS } from "./Defaults";
import { checkPrompt, parsePromptFile, promptFileText } from "./Format";
import { writeFileAtomic } from "./WriteFile";

/**
 * Editing an operation prompt's file: the one check-and-write that the host's `prompts.set` and the agent's `prompt_edit` share, so a text is judged by
 * the rules of the plugin that reads it, and nothing is written when it would be refused.
 */

/** The id as an operation prompt this build has a built-in for, or null. */
export function knownPrompt(id: string): PromptOperation | null {
  return isPromptOperation(id) && builtinPrompt(id) !== null ? id : null;
}

/** The ids a person may edit: those with a built-in in this build. */
export const editablePrompts = (): readonly PromptOperation[] => PROMPT_OPERATIONS.filter((id) => builtinPrompt(id) !== null);

/** Why `text` is not a prompt for `id`, or null when the plugin would take it. */
export function refusalOf(id: PromptOperation, text: string): string | null {
  try {
    checkPrompt(id, parsePromptFile(text));
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : String(error);
  }
}

/** The path of the override file of `id` in `folder`. */
export const promptPath = (folder: string, id: string): string => join(folder, `${id}.md`);

/** The text of the override file, or null when there is none. */
export function readOverride(folder: string, id: PromptOperation): string | null {
  const path = promptPath(folder, id);
  return existsSync(path) ? readFileSync(path, "utf8") : null;
}

/** What an editor starts from: the override file's text, or the built-in as a file. */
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

/**
 * What the history keeps of an override file: its text and what that text parses to. A text that does not parse keeps the raw text only. The one place the
 * snapshot (and so its hash) is made: the host, the tool, the directory hook and the applier all use it.
 */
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

// What this process wrote through `writeOverride` lately, by path: the host and the tool record those themselves (with their caller), so the folder reload must not record them again as a hand edit.
// Held on `globalThis`: the kernel may load the directory plugin as another instance of this module than the host's.
const OWN_WRITES_KEY = Symbol.for("agent-harness.plugin-prompts.own-writes");
const OWN_WRITES: Map<string, { readonly text: string; readonly at: number }> = ((globalThis as Record<symbol, unknown>)[OWN_WRITES_KEY] ??= new Map()) as Map<string, { readonly text: string; readonly at: number }>;
const OWN_WRITE_MS = 10_000;

/** Whether `text` is what `writeOverride` wrote to `path` in the last few seconds (not a hand edit); a match is used up. */
export function takeOwnWrite(path: string, text: string, now: number = Date.now()): boolean {
  const key = resolve(path);
  const own = OWN_WRITES.get(key);
  if (own === undefined || own.text !== text || now - own.at >= OWN_WRITE_MS) {
    return false;
  }
  OWN_WRITES.delete(key);
  return true;
}

/** Check `text` (the whole file) and write it atomically as `<id>.md`. Returns the refusal (and writes nothing), or null when it was written. */
export function writeOverride(folder: string, id: PromptOperation, text: string): string | null {
  const why = refusalOf(id, text);
  if (why === null) {
    const path = promptPath(folder, id);
    writeFileAtomic(path, text);
    OWN_WRITES.set(resolve(path), { text, at: Date.now() });
  }
  return why;
}

/** Remove the override file (none is no error), so the built-in runs again. */
export function removeOverride(folder: string, id: PromptOperation): void {
  rmSync(promptPath(folder, id), { force: true });
}
