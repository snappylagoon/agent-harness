import { AiErrorCode, PromptErrorCode } from "@agent-harness/core";
import type { IVersionApplier } from "@agent-harness/kernel";
import {
  builtinPrompt,
  editablePrompts,
  fileTextOf,
  knownPrompt,
  PROMPT_OPERATIONS,
  type PromptOperation,
  promptSnapshot,
  readOverride,
  refusalOf,
  removeOverride,
  writeOverride,
} from "@agent-harness/plugin-prompts";
import type { PromptsFiles } from "@agent-harness/plugin-prompts/Directory";
import { SessionConflict, SessionNotFound, SessionRefused } from "@agent-harness/sessions/services";
import { scrubbedContentHash } from "@agent-harness/sessions/services";

import type { IHost } from "../Host";
import { versionsOf } from "./Versions";

/**
 * The host's methods for the operation prompts (config/prompts/README.md, "Editing in the app"): one `op_<operation>.md` file per overridden prompt in
 * the `promptsDir` folder, which the `prompts` directory plugin reads. A text is checked with the plugin's own functions (`parsePromptFile`, `checkPrompt`)
 * before anything is written, so the file the host writes is one the plugin accepts. A write or a removal re-reads the folder at once (`promptsFiles`),
 * so the next operation call uses it. Each write is recorded in the version history (kind `prompt`, key the prompt id; a reset is the tombstone).
 */

export type PromptParameterView = { readonly name: string; readonly required: boolean; readonly description: string };
export type PromptTextView = { readonly description: string; readonly template: string; readonly parameters: readonly PromptParameterView[] };
export type PromptListed = {
  readonly id: string;
  readonly description: string;
  readonly parameters: readonly PromptParameterView[];
  readonly overridden: boolean;
  readonly refused: string | null;
  /** The latest version in the history: 0 when the built-in runs and none was recorded; null when no history is kept. */
  readonly version: number | null;
};
export type PromptDetailed = {
  readonly id: string;
  /** The prompt the program ships. */
  readonly builtin: PromptTextView;
  /** The prompt that runs now: the override when its file is good (or was, while a bad edit is refused), else the built-in. */
  readonly current: PromptTextView;
  /** A file for this prompt is in the folder (good or not). */
  readonly overridden: boolean;
  /** The text of the override file as it is, or the built-in as a file when there is none: what an editor starts from. */
  readonly fileText: string;
  /** Why the override file is refused, or null. A refused file leaves the previous prompt running. */
  readonly refused: string | null;
  /** The latest version in the history (see `PromptListed`); after a write, the version it recorded (for a reset, the tombstone). */
  readonly version: number | null;
};
/** What a write answers: the prompt as it runs now, and whether the history skipped the version. */
export type PromptWrittenView = PromptDetailed & { readonly history?: "skipped_too_large" };

type PromptCaller = { readonly id: string };

const filesOf = (host: IHost): PromptsFiles | undefined => host.kernel.root.get("promptsFiles" as never) as PromptsFiles | undefined;

function folderOf(host: IHost): string {
  const folder = host.promptsDir;
  if (folder === null) {
    throw new SessionRefused(PromptErrorCode.NotConfigured, "this host keeps no folder for the operation prompts: start it with a prompts folder");
  }
  return folder;
}

/** The id as an operation prompt this build has a built-in for. */
function known(id: string): PromptOperation {
  const operation = knownPrompt(id);
  if (operation === null) {
    throw new SessionNotFound(PromptErrorCode.NotFound, `'${id}' is not an operation prompt (ids: ${PROMPT_OPERATIONS.join(", ")})`);
  }
  return operation;
}

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

const viewOf = (prompt: { readonly description?: string; readonly template: string; readonly parameters: readonly PromptParameterView[] }): PromptTextView => ({
  description: prompt.description ?? "",
  template: prompt.template,
  parameters: prompt.parameters.map(({ name, required, description }) => ({ name, required, description })),
});

/** The latest version of the prompt: 0 when none is recorded, null when the host keeps no history. */
function versionOf(host: IHost, id: string): number | null {
  const recorder = versionsOf(host);
  return recorder?.enabled === true ? (recorder.latestOf("prompt", id) ?? 0) : null;
}

/** The hash the live override file has in the history (the hash of null when there is no file): what a revision and a restore compare. */
function liveHashOf(folder: string, id: PromptOperation): string {
  const text = readOverride(folder, id);
  return scrubbedContentHash(text === null ? null : (promptSnapshot(id, text) as never));
}

function detailOf(host: IHost, id: PromptOperation, version: number | null = versionOf(host, id)): PromptDetailed {
  const folder = folderOf(host);
  const builtin = builtinPrompt(id);
  if (builtin === null) {
    throw new SessionNotFound(PromptErrorCode.NotFound, `'${id}' has no built-in prompt in this build`);
  }
  const text = readOverride(folder, id);
  const running = host.kernel.root.prompts.get(id);
  return {
    id,
    builtin: viewOf(builtin),
    current: viewOf(running ?? builtin),
    overridden: text !== null,
    fileText: fileTextOf(folder, id),
    refused: text === null ? null : refusalOf(id, text),
    version,
  };
}

/** `prompts.list`: every operation prompt, whether a file overrides it, and why that file is refused when it is. */
export function listPrompts(host: IHost): { readonly items: readonly PromptListed[] } {
  folderOf(host);
  const items = editablePrompts().map((id): PromptListed => {
    const detail = detailOf(host, id);
    return { id, description: detail.current.description, parameters: detail.current.parameters, overridden: detail.overridden, refused: detail.refused, version: detail.version };
  });
  return { items };
}

/** `prompts.get`: one prompt, the built-in and what runs now, and the text of the file to edit. */
export function getPrompt(host: IHost, id: string): PromptDetailed {
  return detailOf(host, known(id));
}

/**
 * `prompts.set`: check `text` (the whole file) as the plugin would, then write it atomically as `<id>.md`. A text that is refused is `prompt_invalid` and
 * nothing is written. With `expectedRevision` (the content hash of the version the caller read; no file hashes as null) a file that no longer hashes so is
 * `version_conflict`. The write is recorded after it succeeded (best effort: the save stands when the history fails).
 */
export async function setPrompt(
  host: IHost,
  input: { readonly id: string; readonly text: string; readonly expectedRevision?: string; readonly note?: string; readonly caller?: PromptCaller },
): Promise<PromptWrittenView> {
  const folder = folderOf(host);
  const id = known(input.id);
  if (input.expectedRevision !== undefined && liveHashOf(folder, id) !== input.expectedRevision) {
    throw new SessionConflict(AiErrorCode.VersionConflict, `'${id}' changed since it was read (revision ${input.expectedRevision}): read it again`);
  }
  const why = writeOverride(folder, id, input.text);
  if (why !== null) {
    throw new SessionRefused(PromptErrorCode.Invalid, why);
  }
  filesOf(host)?.refresh();
  const recorder = versionsOf(host);
  let version = versionOf(host, id);
  let history: "skipped_too_large" | undefined;
  if (recorder?.enabled === true) {
    try {
      const recorded = await recorder.recordFull("prompt", id, promptSnapshot(id, input.text), {
        author: input.caller?.id ?? null,
        source: "api",
        ...(input.note === undefined ? {} : { note: input.note }),
        parentVersion: recorder.latestOf("prompt", id),
      });
      version = recorded.version;
      history = recorded.history;
    } catch (error) {
      console.warn(`prompt history could not record '${id}': ${reasonOf(error)}`);
      version = null;
    }
  }
  return { ...detailOf(host, id, version), ...(history === undefined ? {} : { history }) };
}

/**
 * `prompts.reset`: remove the override file (none is no error), so the built-in runs again. The current file is recorded first (when not yet) and then the
 * tombstone, awaited: a history that fails is `version_record_failed` and the file stays. No file: nothing is recorded.
 */
export async function resetPrompt(host: IHost, id: string, caller?: PromptCaller): Promise<PromptWrittenView> {
  const folder = folderOf(host);
  const operation = known(id);
  const recorder = versionsOf(host);
  const current = readOverride(folder, operation);
  let version = versionOf(host, operation);
  let history: "skipped_too_large" | undefined;
  if (recorder?.enabled === true && current !== null) {
    try {
      await recorder.recordFull("prompt", operation, promptSnapshot(operation, current), { author: null, source: "system" });
      const recorded = await recorder.recordFull("prompt", operation, null, { author: caller?.id ?? null, source: "api" });
      version = recorded.version;
      history = recorded.history;
    } catch (error) {
      throw new SessionRefused(AiErrorCode.VersionRecordFailed, `the history could not record the reset of '${operation}', so nothing was removed: ${reasonOf(error)}`);
    }
  }
  removeOverride(folder, operation);
  filesOf(host)?.refresh();
  return { ...detailOf(host, operation, version), ...(history === undefined ? {} : { history }) };
}

/**
 * The prompts applier of the history (kind `prompt`, key the prompt id): a restore writes the recorded file back, after the plugin's checks run again
 * (`prompt_invalid` and nothing written). It refuses when the file on disk is not what the latest version recorded (`version_conflict`); restoring a
 * tombstone is a reset.
 */
export function promptsApplier(host: IHost): IVersionApplier {
  return {
    tombstones: true,
    async apply(key, content, context): Promise<void> {
      const folder = folderOf(host);
      const id = known(key);
      if (context.latestHash !== null && liveHashOf(folder, id) !== context.latestHash) {
        throw new SessionConflict(AiErrorCode.VersionConflict, `'${id}' changed on disk since its latest version: save or reload it first`);
      }
      if (content === null) {
        removeOverride(folder, id);
      } else {
        const why = writeOverride(folder, id, String(content["fileText"] ?? ""));
        if (why !== null) {
          throw new SessionRefused(PromptErrorCode.Invalid, why);
        }
      }
      filesOf(host)?.refresh();
    },
  };
}
