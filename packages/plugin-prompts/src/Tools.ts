import { AiErrorCode, OPERATIONS } from "@agent-harness/core";
import { definePlugin, PluginCapability } from "@agent-harness/kernel";

import { builtinPrompt } from "./Defaults";
import { editablePrompts, fileTextOf, knownPrompt, promptSnapshot, readOverride, refusalOf, removeOverride, writeOverride } from "./Edit";

/**
 * Plugin `prompts-tools`: the agent's two tools for the operation prompts, the same check-and-write as the app's `prompts.set` (`Edit.ts`).
 *
 * `prompt_get` reads (no approval): with no `id` the ids of the prompts that can be edited, with one the built-in, the text that runs now, whether a file
 * overrides it, the file text an editor starts from, and why that file is refused. `prompt_edit` writes (asks a person every call, who sees the exact id and
 * text): `text` is the whole prompt file and is checked before anything is written; `reset: true` removes the override so the built-in runs again.
 */

const TITLE_PROMPT_ID = OPERATIONS["title.generate"].promptId;

export const PROMPT_GET_TOOL = "prompt_get";
export const PROMPT_EDIT_TOOL = "prompt_edit";

const str = (input: Readonly<Record<string, unknown>>, key: string): string => (typeof input[key] === "string" ? (input[key] as string) : "");

export default definePlugin<Record<string, never>>({
  name: "prompts-tools",
  inject: ["tools", "prompts", "promptsFiles"],
  capabilities: [PluginCapability.ContributeTools],
  apply(ctx) {
    const folder = (): string => {
      const directory = ctx.promptsFiles.directory;
      if (directory === null) {
        throw new Error("this app keeps no folder for the operation prompts");
      }
      return directory;
    };
    const known = (id: string) => {
      const operation = knownPrompt(id);
      if (operation === null) {
        throw new Error(`'${id}' is not an operation prompt (ids: ${editablePrompts().join(", ")})`);
      }
      return operation;
    };
    const detail = (id: ReturnType<typeof known>) => {
      const text = readOverride(folder(), id);
      const builtin = builtinPrompt(id)!;
      const running = ctx.prompts.get(id);
      const view = (p: { readonly description?: string; readonly template: string }) => ({ description: p.description ?? "", template: p.template });
      return {
        id,
        builtin: view(builtin),
        current: view(running ?? builtin),
        overridden: text !== null,
        fileText: fileTextOf(folder(), id),
        refused: text === null ? null : refusalOf(id, text),
      };
    };
    ctx.tools.register(
      PROMPT_GET_TOOL,
      {
        description:
          "Read an operation prompt (the text the app uses for one of its own model calls, such as a title or a summary). With no `id` it lists the ids; with an `id` it returns " +
          "the built-in prompt, the one that runs now, whether a file overrides it, the file text to start an edit from, and why that file is refused, if it is.",
        access: "read",
        inputSchema: { type: "object", properties: { id: { type: "string", description: `A prompt id such as \`${TITLE_PROMPT_ID}\`. Leave out to list the ids.` } } },
        handler: (input) => {
          const id = str(input, "id").trim();
          return JSON.stringify(id === "" ? { ids: editablePrompts() } : detail(known(id)), null, 2);
        },
      },
      ctx,
    );
    ctx.tools.register(
      PROMPT_EDIT_TOOL,
      {
        description:
          "Set or reset the override of an operation prompt. `text` is the WHOLE prompt file (front matter and template), checked before anything is written: a text the app " +
          "would refuse writes nothing and the reason is the error. `reset: true` removes the override so the built-in runs again. Read it first with `prompt_get`. A person approves every call.",
        access: "write",
        inputSchema: {
          type: "object",
          properties: {
            id: { type: "string", description: `A prompt id such as \`${TITLE_PROMPT_ID}\`.` },
            text: { type: "string", description: "The whole prompt file. Leave out with `reset`." },
            reset: { type: "boolean", description: "Remove the override: the built-in runs again." },
          },
          required: ["id"],
        },
        handler: async (input, call) => {
          const id = known(str(input, "id").trim());
          const author = typeof call.extras?.conversationId === "string" ? call.extras.conversationId : null;
          const versions = ctx.get("versions");
          if (input.reset === true) {
            // the tombstone is recorded first: a history that fails refuses the reset and the file stays
            const current = readOverride(folder(), id);
            if (versions !== undefined && current !== null) {
              try {
                await versions.record("prompt", id, promptSnapshot(id, current), { author: null, source: "system" });
                await versions.record("prompt", id, null, { author, source: "tool" });
              } catch (error) {
                throw new Error(`${AiErrorCode.VersionRecordFailed}: the history could not record the reset, so nothing was removed: ${error instanceof Error ? error.message : String(error)}`);
              }
            }
            removeOverride(folder(), id);
            ctx.promptsFiles.refresh();
            return `reset ${id}: the built-in prompt runs again`;
          }
          const text = str(input, "text");
          if (text.trim() === "") {
            throw new Error("give the whole prompt file as `text`, or `reset: true`");
          }
          const why = writeOverride(folder(), id, text);
          if (why !== null) {
            throw new Error(`the prompt was refused and nothing was written: ${why}`);
          }
          ctx.promptsFiles.refresh();
          if (versions !== undefined) {
            try {
              await versions.record("prompt", id, promptSnapshot(id, text), { author, source: "tool" });
            } catch (error) {
              console.warn(`prompt history could not record '${id}': ${error instanceof Error ? error.message : String(error)}`);
            }
          }
          return `wrote ${id}: it is used by the next call`;
        },
      },
      ctx,
    );
  },
});
