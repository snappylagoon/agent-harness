import { SYSTEM_PROMPT_HISTORY_LIMIT, SYSTEM_PROMPT_MAX_BYTES, SystemPromptErrorCode, SystemPromptVersionSource } from "@agent-harness/core/PromptErrors";
import { fail } from "@agent-harness/client-sdk/testing";
import type { Script } from "@agent-harness/client-sdk/testing";

const BUILTIN = "You are a careful assistant.\nAnswer plainly and say when you are unsure.";

type Version = { version: number; at: string; source: string; replacement: string | null; addition: string | null };
type State = { replacement: string | null; addition: string | null; revision: number; last: number; versions: Version[] };

const clean = (text: unknown): string | null => (typeof text !== "string" || text.trim() === "" ? null : text);

/** `system_prompt.get`, `set` and `reset` over two texts in memory, as the host keeps them in two files, with the last versions of both. */
export function createSystemPrompt(options: { readonly writable?: boolean; readonly publish?: () => void } = {}): Script {
  const writable = options.writable !== false;
  const state: State = { replacement: null, addition: null, revision: 0, last: 0, versions: [] };
  const view = () => ({
    builtin: BUILTIN,
    replacement: state.replacement,
    addition: state.addition,
    effective: [state.replacement ?? BUILTIN, state.addition].filter((part): part is string => part !== null).join("\n\n"),
    writable,
    revision: String(state.revision),
    versions: state.versions,
  });
  const record = (): void => {
    const latest = state.versions[0] ?? { replacement: null, addition: null };
    if (latest.replacement === state.replacement && latest.addition === state.addition) return;
    state.last += 1;
    state.versions = [{ version: state.last, at: new Date().toISOString(), source: SystemPromptVersionSource.App, replacement: state.replacement, addition: state.addition }, ...state.versions].slice(0, SYSTEM_PROMPT_HISTORY_LIMIT);
  };
  const guard = (): void => {
    if (!writable) throw fail(SystemPromptErrorCode.NotConfigured, "This host keeps no system prompt folder");
  };
  return {
    "system_prompt.get": () => view(),
    "system_prompt.set": (params) => {
      guard();
      const input = params as { replacement?: string | null; addition?: string | null; expectedRevision?: string };
      for (const text of [input.replacement, input.addition]) {
        if (typeof text === "string" && new TextEncoder().encode(text).length > SYSTEM_PROMPT_MAX_BYTES) {
          throw fail(SystemPromptErrorCode.TooLarge, `A text is larger than ${SYSTEM_PROMPT_MAX_BYTES / 1024} KiB`);
        }
      }
      if (input.replacement !== undefined) state.replacement = clean(input.replacement);
      if (input.addition !== undefined) state.addition = clean(input.addition);
      record();
      state.revision += 1;
      options.publish?.();
      return view();
    },
    "system_prompt.reset": () => {
      guard();
      state.replacement = null;
      record();
      state.revision += 1;
      options.publish?.();
      return view();
    },
  };
}
