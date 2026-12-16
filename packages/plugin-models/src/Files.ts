import { modelFilePaths, readModelFiles, withLocalSpeech, type ModelFiles } from "@agent-harness/core";

declare module "@deepseek-ai/cordis" {
  interface Events {
    /** The model files were refused after an edit (they do not parse, or do not add up together): the models of the last good version keep serving. */
    "models/refused"(refusal: IModelFilesRefusal): void;
  }
}

/** What `models/refused` carries: the files read and why, naming the file and the row (every plugin that follows the files announces it). */
export interface IModelFilesRefusal {
  readonly paths: readonly string[];
  readonly message: string;
}

export type ModelFilePaths = {
  readonly labs?: string | undefined;
  readonly providers?: string | undefined;
  /** The user layer's file (`models.user.yaml`); it need not exist yet. */
  readonly user?: string | undefined;
};
export type { ModelFiles };
export type LocatedModelFiles = { readonly labs: string | null; readonly providers: string | null; readonly user: string | null };

/**
 * The files' paths: the ones given, else where `modelFilePaths` finds them (the user file is the one `AGENT_HARNESS_MODELS_USER` names,
 * and is never looked for beside the source); `null` when no file is there and none is named.
 */
export function locateModelFiles(given: ModelFilePaths = {}): LocatedModelFiles | null {
  const found = modelFilePaths();
  const paths = { labs: given.labs ?? found.labs, providers: given.providers ?? found.providers, user: given.user ?? found.user };
  return paths.labs === null && paths.providers === null && paths.user === null ? null : paths;
}

/** The files, read and checked together (the user layer merged over the shipped ones), with the local speech provider layered in (`withLocalSpeech`); throws an error naming the file and the row when they do not add up. */
export function readFiles(paths: LocatedModelFiles): ModelFiles {
  return withLocalSpeech(readModelFiles(paths));
}

/** The paths a refusal names: every file that is named. */
export function refusalPaths(paths: LocatedModelFiles): string[] {
  return [paths.labs, paths.providers, paths.user].filter((path): path is string => path !== null);
}
