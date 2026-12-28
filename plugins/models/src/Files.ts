import { modelFilePaths, readModelFiles, withLocalSpeech, type ModelFiles } from "@agent-harness/plugin-sdk";

declare module "@deepseek-ai/cordis" {
  interface Events {
    "models/refused"(refusal: IModelFilesRefusal): void;
  }
}

export interface IModelFilesRefusal {
  readonly paths: readonly string[];
  readonly message: string;
}

export type ModelFilePaths = {
  readonly labs?: string | undefined;
  readonly providers?: string | undefined;
  readonly user?: string | undefined;
};
export type { ModelFiles };
export type LocatedModelFiles = { readonly labs: string | null; readonly providers: string | null; readonly user: string | null };

export function locateModelFiles(given: ModelFilePaths = {}): LocatedModelFiles | null {
  const found = modelFilePaths();
  const paths = { labs: given.labs ?? found.labs, providers: given.providers ?? found.providers, user: given.user ?? found.user };
  return paths.labs === null && paths.providers === null && paths.user === null ? null : paths;
}

export function readFiles(paths: LocatedModelFiles): ModelFiles {
  return withLocalSpeech(readModelFiles(paths));
}

export function refusalPaths(paths: LocatedModelFiles): string[] {
  return [paths.labs, paths.providers, paths.user].filter((path): path is string => path !== null);
}
