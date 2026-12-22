import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";

const str = z.string();

const SystemPromptVersion = z.object({
  version: z.number().int().meta({ description: "The number of the version: counts up with every save that changed a text, and a number is never used twice" }),
  at: str.meta({ description: "When the version was saved (ISO 8601)" }),
  source: str.meta({ description: "What saved it: `app`" }),
  replacement: str.nullable().meta({ description: "The replacement text at that version; null when there was no replacement file" }),
  addition: str.nullable().meta({ description: "The addition text at that version; null when there was no addition file" }),
});

const SystemPromptView = z.object({
  builtin: str.meta({ description: "The prompt the program ships (`config/system_prompt.md`); empty when the host has none" }),
  replacement: str.nullable().meta({ description: "The text of `system_prompt.md` in the host's system prompt folder, which replaces the built-in one; null when there is no such file" }),
  addition: str.nullable().meta({ description: "The text of `system_prompt.append.md`, which is added after the prompt; null when there is no such file" }),
  effective: str.meta({ description: "The text the model gets as its system prompt: the replacement or else the built-in text, then the addition" }),
  writable: z.boolean().meta({ description: "True when the host has a system prompt folder, so `system_prompt.set` and `system_prompt.reset` can write" }),
  revision: str.meta({ description: "A hash of the two files as they are; pass it as `expected_revision` to refuse a write over a change made meanwhile" }),
  versions: z.array(SystemPromptVersion).meta({ description: "The last 8 versions of the two texts, newest first. Every save that changes a text adds one; the ninth drops the oldest. Built-in (both texts null) is not listed: it is always there. Restore one by passing its two texts to `system_prompt.set`" }),
});

const text = str.nullable().optional();

export const systemPrompt = methodsOf([
  defineMethod({
    method: "system_prompt.get",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/system_prompt`, status: 200 },
    summary: "The system prompt in force: the built-in text, the replacement file, the addition file and the text the model gets",
    params: z.strictObject({}),
    result: SystemPromptView,
    errors: [],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "system_prompt.set",
    transport: "rest",
    rest: { verb: "PUT", route: `${HARNESS_PREFIX}/system_prompt`, status: 200 },
    summary: "Write the replacement file and/or the addition file of the system prompt. A key left out stays as it is; null or blank text removes that file. A save that changes a text adds a version to `versions`. The next message of every session reads it",
    params: z.strictObject({
      replacement: text.meta({ description: "The whole prompt, in place of the built-in text" }),
      addition: text.meta({ description: "Text added after the prompt (the common case)" }),
      expected_revision: str.optional().meta({ description: "The `revision` the caller read: when the files now differ, the write is `version_conflict`. Left out, the last write wins" }),
    }),
    result: SystemPromptView,
    errors: ["system_prompt_not_configured", "system_prompt_too_large", "system_prompt_invalid", "version_conflict"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "system_prompt.reset",
    transport: "rest",
    rest: { verb: "DELETE", route: `${HARNESS_PREFIX}/system_prompt`, status: 200 },
    summary: "Remove the replacement file, so the built-in prompt is used again (the addition file stays; no file is no error)",
    params: z.strictObject({}),
    result: SystemPromptView,
    errors: ["system_prompt_not_configured", "system_prompt_invalid"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
]);
