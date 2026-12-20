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


export type PromptParameterView = { readonly name: string; readonly required: boolean; readonly description: string };
export type PromptTextView = { readonly description: string; readonly template: string; readonly parameters: readonly PromptParameterView[] };
export type PromptListed = {
  readonly id: string;
  readonly description: string;
  readonly parameters: readonly PromptParameterView[];
  readonly overridden: boolean;
  readonly refused: string | null;
  readonly version: number | null;
};
export type PromptDetailed = {
  readonly id: string;
  readonly builtin: PromptTextView;
  readonly current: PromptTextView;
  readonly overridden: boolean;
  readonly fileText: string;
  readonly refused: string | null;
  readonly version: number | null;
};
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

function versionOf(host: IHost, id: string): number | null {
  const recorder = versionsOf(host);
  return recorder?.enabled === true ? (recorder.latestOf("prompt", id) ?? 0) : null;
}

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

export function listPrompts(host: IHost): { readonly items: readonly PromptListed[] } {
  folderOf(host);
  const items = editablePrompts().map((id): PromptListed => {
    const detail = detailOf(host, id);
    return { id, description: detail.current.description, parameters: detail.current.parameters, overridden: detail.overridden, refused: detail.refused, version: detail.version };
  });
  return { items };
}

export function getPrompt(host: IHost, id: string): PromptDetailed {
  return detailOf(host, known(id));
}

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
