import { z } from "zod";

import { defineMethod, methodsOf } from "../Method";
import { Scope } from "../Scopes";
import { page } from "../wire/Pagination";
import { HARNESS_PREFIX } from "../wire/Prefixes";
import { Id } from "../wire/Primitives";

const str = z.string();

export const UserPromptArgument = z.object({
  name: str,
  description: str,
  required: z.boolean(),
  type: z.enum(["string", "number", "boolean", "enum", "session", "file"]),
  choices: z.array(str).optional(),
});

export const UserPromptView = z.object({
  id: str.meta({ description: "The registry id (unique); `name` is what a person types after `!`" }),
  name: str.meta({ description: "With its namespace (`git:status`, `bundle:review`)" }),
  namespace: str.nullable(),
  description: str,
  arguments: z.array(UserPromptArgument),
  argument_hint: str,
  plugin: str.nullable().meta({ description: "The plugins row that registered it; null for a prompt of a working folder" }),
  origin: z.enum(["shipped", "user", "workspace", "plugin"]).meta({ description: "A `workspace` prompt is untrusted content: the app must show it" }),
  can_edit: z.boolean().meta({ description: "A file directly in the host's user prompts folder: `user_prompts.save` (with its id) and `user_prompts.delete` may change it. False for a shipped example, a bundle's, a working folder's or a namespaced one" }),
  enabled: z.boolean(),
  disabled_reason: z.enum(["not_enabled", "disabled", "workspace_off", "colliding", "shadowed", "malformed"]).nullable(),
  override: z.boolean(),
  standing: z.enum(["active", "shadowed", "colliding"]),
});

export const UserPromptDetail = UserPromptView.extend({
  template: str.meta({ description: "The body of the prompt: placeholders `$ARGUMENTS`, `$1` to `$9`, `$name`, `$$`" }),
  file_text: str.meta({ description: "The whole file as written (front matter and body) for a prompt with `can_edit`; for any other prompt the file it would be saved as (what to copy into a new prompt)" }),
});

const promptId = str.min(1).meta({ description: "The `id` of `user_prompts.list` (a name, with or without `!`, is also taken)" });
const sessionIdQuery = Id.optional().meta({ description: "With a session: what is on in it (including workspace prompts when allowed); the caller needs to view it" });

export const userPrompts = methodsOf([
  defineMethod({
    method: "user_prompts.list",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/user-prompts`, status: 200 },
    summary: "The reusable user prompts (`!name`), with what is on in a session and whether each is editable",
    params: z.strictObject({ session_id: sessionIdQuery }),
    result: page(UserPromptView),
    errors: ["session_not_found"],
    scope: Scope.Any,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "user_prompts.get",
    transport: "rest",
    rest: { verb: "GET", route: `${HARNESS_PREFIX}/user-prompts/{prompt_id}`, status: 200 },
    summary: "One reusable user prompt in full: the list view with its template, the text of its file, and whether a person may edit it",
    params: z.strictObject({ prompt_id: promptId }),
    result: z.object({ prompt: UserPromptDetail }),
    errors: ["user_prompt_not_found"],
    scope: Scope.Any,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "user_prompts.save",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/user-prompts`, status: 200 },
    summary: "Write a reusable user prompt: `text` is the whole file (front matter and body). A new prompt (no `prompt_id`) with a name that any prompt has is refused; with `prompt_id` a prompt of the user's folder is updated (a changed `name` renames the file)",
    params: z.strictObject({
      text: str.meta({ description: "The whole file: `---` front matter (`name`, `description`, `arguments`, `argument-hint`) `---` and the template. `override: true`, `confirm: true`, `model`, `allowed-tools` and a namespaced name are refused" }),
      prompt_id: promptId.optional().meta({ description: "The prompt being updated (a file of the user's folder). Left out, a new prompt is made and `name` is needed in the front matter" }),
    }),
    result: z.object({ prompt: UserPromptDetail }),
    errors: ["user_prompt_invalid", "user_prompt_exists", "user_prompt_read_only", "user_prompt_not_found", "user_prompts_not_configured"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
  defineMethod({
    method: "user_prompts.delete",
    transport: "rest",
    rest: { verb: "DELETE", route: `${HARNESS_PREFIX}/user-prompts/{prompt_id}`, status: 200 },
    summary: "Remove the file of a prompt of the user's folder. Any other prompt is refused",
    params: z.strictObject({ prompt_id: promptId }),
    result: z.object({}),
    errors: ["user_prompt_not_found", "user_prompt_read_only", "user_prompts_not_configured"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
  defineMethod({
    method: "user_prompts.import",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/user-prompts/import`, status: 200 },
    summary: "Read a reusable prompt from file text: check it as `user_prompts.save` does, say what it is and whether the name is taken, and write it only when `save` is true",
    params: z.strictObject({
      text: str.meta({ description: "The whole file; `name` is needed in its front matter" }),
      save: z.boolean().default(false).meta({ description: "Write the prompt into the user's folder when it is valid (a name already taken is refused `user_prompt_exists`)" }),
    }),
    result: z.object({
      valid: z.boolean(),
      errors: z.array(z.object({ path: str.meta({ description: "Empty: the file as a whole" }), message: str })),
      preview: z
        .object({ name: str, description: str, arguments: z.array(UserPromptArgument), argument_hint: str, template: str, file_text: str })
        .nullable()
        .meta({ description: "What the file says; null when it is not valid" }),
      exists: z.boolean().meta({ description: "A prompt of this name is already listed" }),
      saved: UserPromptDetail.nullable().meta({ description: "The prompt as written, when `save` was true and it was valid" }),
    }),
    errors: ["user_prompt_exists", "user_prompts_not_configured"],
    scope: Scope.ConfigAdmin,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: false,
  }),
  defineMethod({
    method: "user_prompts.export",
    transport: "rest",
    rest: { verb: "POST", route: `${HARNESS_PREFIX}/user-prompts/{prompt_id}/export`, status: 200 },
    summary: "The file text of a reusable user prompt, to share, and a name for the file",
    params: z.strictObject({ prompt_id: promptId }),
    result: z.object({ text: str, file_name: str.meta({ description: "A name for the file: `<name>.md`" }) }),
    errors: ["user_prompt_not_found"],
    scope: Scope.Any,
    host: "NEW",
    hostStatus: "NEW",
    idempotent: true,
  }),
]);
