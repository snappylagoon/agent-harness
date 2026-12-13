import { zipSync } from "fflate";

// Skills from a zip or a folder the person chooses in the Skills tab (docs/MARKETPLACE.md, "Skill repositories"). A zip goes up as it is; a folder is zipped here
// first, so that both reach the engine the same way (`marketplace.upload`) whether the engine is on this machine or on another. Pure, apart from reading the
// chosen files, so the tests prove it without a DOM.

/** What a folder may weigh to be sent: a tree of skills is text, so this is generous. The engine checks its own limits again. */
export const FOLDER_UPLOAD_LIMITS = { files: 5_000, bytes: 50 * 1024 * 1024 } as const;

/** Folders that are never sent: a repository's history and installed packages hold no skill. */
const SKIPPED = new Set([".git", "node_modules", ".DS_Store"]);

/** What is wrong with what was chosen, in words a person reads. */
export class ArchiveProblem extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArchiveProblem";
  }
}

export type FolderFile = { readonly path: string; readonly data: Uint8Array };

export const isZipName = (name: string): boolean => /\.zip$/i.test(name);

const MB = 1024 * 1024;

/** The files of a folder as one zip. `path` is relative to the folder's parent, so the folder's own name is the first part (the engine takes such a wrapper off). */
export function zipFolder(files: readonly FolderFile[]): Uint8Array {
  const kept = files.filter((file) => !file.path.split("/").some((part) => SKIPPED.has(part)));
  if (kept.length === 0) {
    throw new ArchiveProblem("The folder has no files to send.");
  }
  if (kept.length > FOLDER_UPLOAD_LIMITS.files) {
    throw new ArchiveProblem(`The folder has ${kept.length} files: at most ${FOLDER_UPLOAD_LIMITS.files} can be sent. Zip it yourself, leaving out what is not a skill.`);
  }
  const bytes = kept.reduce((sum, file) => sum + file.data.length, 0);
  if (bytes > FOLDER_UPLOAD_LIMITS.bytes) {
    throw new ArchiveProblem(`The folder is ${Math.ceil(bytes / MB)} MB: at most ${FOLDER_UPLOAD_LIMITS.bytes / MB} MB can be sent. Zip it yourself, leaving out what is not a skill.`);
  }
  return zipSync(Object.fromEntries(kept.map((file) => [file.path, file.data])));
}

/** The name of the chosen folder: the first part of the paths the browser gives (`team-skills/a/SKILL.md`), or `skills` when there is none. */
export function folderNameOf(paths: readonly string[]): string {
  const first = paths[0]?.split("/")[0] ?? "";
  return first === "" ? "skills" : first;
}

/** The files a folder chooser gave, read into memory. The browser's `webkitRelativePath` is the path inside the chosen folder, with its name first. */
export async function readFolder(files: readonly File[]): Promise<FolderFile[]> {
  return await Promise.all(
    files.map(async (file) => ({
      path: (file.webkitRelativePath || file.name).replaceAll("\\", "/"),
      data: new Uint8Array(await file.arrayBuffer()),
    })),
  );
}
