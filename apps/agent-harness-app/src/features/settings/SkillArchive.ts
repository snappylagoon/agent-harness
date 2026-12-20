import { zipSync } from "fflate";


export const FOLDER_UPLOAD_LIMITS = { files: 5_000, bytes: 50 * 1024 * 1024 } as const;

const SKIPPED = new Set([".git", "node_modules", ".DS_Store"]);

export class ArchiveProblem extends Error {
  constructor(message: string) {
    super(message);
    this.name = "ArchiveProblem";
  }
}

export type FolderFile = { readonly path: string; readonly data: Uint8Array };

export const isZipName = (name: string): boolean => /\.zip$/i.test(name);

const MB = 1024 * 1024;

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

export function folderNameOf(paths: readonly string[]): string {
  const first = paths[0]?.split("/")[0] ?? "";
  return first === "" ? "skills" : first;
}

export async function readFolder(files: readonly File[]): Promise<FolderFile[]> {
  return await Promise.all(
    files.map(async (file) => ({
      path: (file.webkitRelativePath || file.name).replaceAll("\\", "/"),
      data: new Uint8Array(await file.arrayBuffer()),
    })),
  );
}
