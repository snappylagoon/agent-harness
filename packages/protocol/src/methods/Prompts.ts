import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { page } from "../wire/Pagination";
import { HistoryNote } from "../wire/Views";

const str = z.string();

const PromptParameter = z.object({
  name: str,
  required: z.boolean(),
  description: str,
});

/** A prompt as text: what an operation sends as its system message, and the values it fills into it. */
const PromptText = z.object({
  description: str,
  template: str.meta({ description: "The body: placeholders are `$name` or `${name}`, `$$` is a literal dollar" }),
  parameters: z.array(PromptParameter).meta({ description: "What the operation fills in; a file must declare exactly this set, or none" }),
});

const PromptListed = z.object({
  id: str.meta({ description: "`op_`, the aspect and the operation in snake_case (the operations table in core says it); the file is `<id>.md`" }),
  description: str.meta({ description: "Of the prompt that runs now" }),
  parameters: z.array(PromptParameter),
  overridden: z.boolean().meta({ description: "A file for this prompt is in the host's prompts folder (good or refused)" }),
  refused: str.nullable().meta({ description: "Why that file is refused (the previous prompt keeps running), or null" }),
  version: z.number().int().nullable().meta({ description: "The latest version of this prompt in the history (`versions.list`); 0 when the built-in runs and no override was ever recorded; null when no history is kept. After a write: the version it recorded (for a reset, the tombstone that makes it restorable)" }),
});

const PromptDetail = z.object({
  id: str,
  builtin: PromptText.meta({ description: "The prompt the program ships" }),
  current: PromptText.meta({ description: "The prompt that runs now: the override when its file is good (the last good one while a bad edit is refused), else the built-in" }),
  overridden: z.boolean(),
  file_text: str.meta({ description: "The whole text of the override file as it is (front matter and body), or the built-in written as a file when there is none: what an editor starts from and `prompts.set` takes back" }),
  refused: str.nullable(),
  version: z.number().int().nullable().meta({ description: "The latest version of this prompt in the history (`versions.list`); 0 when the built-in runs and no override was ever recorded; null when no history is kept. After a write: the version it recorded (for a reset, the tombstone that makes it restorable)" }),
});

/** What a write answers: the prompt as it runs now (its `version` is the one this write recorded), and whether the history skipped it. */
const PromptWritten = PromptDetail.extend({
  history: HistoryNote.optional().meta({ description: "`skipped_too_large`: the write worked but the version was not recorded" }),
});

const id = str.min(1).meta({ description: "A prompt id, as `prompts.list` gives it" });

export const prompts = methodsOf([
  defineMethod({
    method: "prompts.list",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/prompts`, status: 200 },
    summary: "The operation prompts a person may replace (the title, the summaries, the facts ...), whether a file of the host's prompts folder replaces each, and why a file is refused",
    params: z.strictObject({}),
    result: page(PromptListed),
    errors: ["prompts_not_configured"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "prompts.get",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/prompts/{id}`, status: 200 },
    summary: "One operation prompt: the built-in, the one that runs now, and the file text to edit",
    params: z.strictObject({ id }),
    result: PromptDetail,
    errors: ["prompt_not_found", "prompts_not_configured"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "prompts.set",
    transport: "rest",
    rest: { verb: "PUT", route: `${HARNESS_PREFIX}/prompts/{id}`, status: 200 },
    summary: "Replace an operation prompt with a file: `text` is the whole file (front matter and body). It is checked as the prompts plugin checks a file, and a refused text writes nothing. The next call of the operation uses it",
    params: z.strictObject({
      id,
      text: str.meta({ description: "The whole file: `---` front matter (`description`, `parameters`, `plain`) `---` and the template body" }),
      expected_revision: str.optional().meta({ description: "The `content_hash` of the version the caller read: when the file now hashes differently, the write is `version_conflict`. Left out, the last write wins" }),
      note: str.max(500).optional().meta({ description: "Free text kept with the new version of the history" }),
    }),
    result: PromptWritten,
    errors: ["prompt_not_found", "prompt_invalid", "prompts_not_configured", "version_conflict"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "prompts.reset",
    transport: "rest",
    rest: { verb: "DELETE", route: `${HARNESS_PREFIX}/prompts/{id}`, status: 200 },
    summary: "Remove the override file of an operation prompt, so the built-in runs again (no file is no error)",
    params: z.strictObject({ id }),
    result: PromptWritten,
    errors: ["prompt_not_found", "prompts_not_configured", "version_record_failed"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
]);
