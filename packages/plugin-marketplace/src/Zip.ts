import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, resolve, sep } from "node:path";

import { unzipSync } from "fflate";

import { MarketplaceError, MarketplaceErrorCode } from "./Store";

/**
 * Reading a zip a person hands over (docs/MARKETPLACE.md, "Skill repositories"): a zip of skills is untrusted bytes, so it is read with limits and into a
 * folder it cannot leave.
 *
 * - **No path leaves the folder.** An entry whose name is absolute, has a drive letter, or climbs with `..` refuses the whole zip (nothing is written first).
 * - **No bomb.** The count of entries, the size of one file and the total size are checked from the zip's own table before anything is inflated.
 * - **Plain files only.** A directory entry makes its folder, anything else is written as a file (a link in a zip is only a file that holds its target's name).
 * - **Noise is dropped**: the `__MACOSX/` folder and `.DS_Store`, and a single folder that wraps everything (`repo-main/` of a GitHub download) is taken off.
 */
export interface IZipLimits {
  /** The zip file itself. */
  readonly zipBytes: number;
  readonly entries: number;
  /** One file, unpacked. */
  readonly fileBytes: number;
  /** All of it, unpacked. */
  readonly totalBytes: number;
}

export const ZIP_LIMITS: IZipLimits = { zipBytes: 100 * 1024 * 1024, entries: 20_000, fileBytes: 50 * 1024 * 1024, totalBytes: 300 * 1024 * 1024 };

const refused = (message: string): MarketplaceError => new MarketplaceError(MarketplaceErrorCode.Invalid, message);

/** The zip's magic: a zip starts with `PK`. */
export const looksLikeZip = (data: Uint8Array): boolean => data.length >= 4 && data[0] === 0x50 && data[1] === 0x4b;

/** The path of an entry inside the folder, or null for an entry that is dropped. Throws for one that would leave it. */
function safeName(raw: string): string | null {
  const name = raw.replaceAll("\\", "/");
  if (name.startsWith("__MACOSX/") || name.split("/").pop() === ".DS_Store") {
    return null;
  }
  if (name.startsWith("/") || /^[A-Za-z]:/.test(name) || name.split("/").includes("..")) {
    throw refused(`the zip holds a path that leaves its folder: ${raw}`);
  }
  return name;
}

/** Write the zip's files under `dest` (which exists or is made). Returns how many files and bytes. Throws `invalid` for a zip that is not one, is too big or is unsafe. */
export function extractZip(data: Uint8Array, dest: string, limits: IZipLimits = ZIP_LIMITS): { readonly files: number; readonly bytes: number } {
  if (data.length > limits.zipBytes) {
    throw refused(`the zip is ${data.length} bytes: at most ${limits.zipBytes}`);
  }
  if (!looksLikeZip(data)) {
    throw refused("this is not a zip file");
  }
  let entries = 0;
  let total = 0;
  let found: Record<string, Uint8Array>;
  try {
    found = unzipSync(data, {
      // the table of the zip says each entry's size before it is inflated: a bomb is refused here, not after it filled the memory
      filter: (file) => {
        entries += 1;
        total += file.originalSize;
        if (entries > limits.entries) {
          throw refused(`the zip holds more than ${limits.entries} entries`);
        }
        if (file.originalSize > limits.fileBytes) {
          throw refused(`${file.name} is ${file.originalSize} bytes unpacked: at most ${limits.fileBytes} for one file`);
        }
        if (total > limits.totalBytes) {
          throw refused(`the zip unpacks to more than ${limits.totalBytes} bytes`);
        }
        safeName(file.name);
        return true;
      },
    });
  } catch (error) {
    if (error instanceof MarketplaceError) {
      throw error;
    }
    throw refused(`this zip cannot be read: ${error instanceof Error ? error.message : String(error)}`);
  }
  const names = Object.keys(found)
    .map((raw) => ({ raw, name: safeName(raw) }))
    .filter((one): one is { raw: string; name: string } => one.name !== null && !one.name.endsWith("/"));
  // one folder around everything is the download's wrapper: take it off
  const tops = new Set(names.map((one) => one.name.split("/")[0]));
  const wrapper = tops.size === 1 && names.every((one) => one.name.includes("/")) ? `${[...tops][0]}/` : "";
  const root = resolve(dest);
  let bytes = 0;
  mkdirSync(root, { recursive: true });
  for (const { raw, name } of names) {
    const target = resolve(root, wrapper === "" ? name : name.slice(wrapper.length));
    if (isAbsolute(name) || (target !== root && !target.startsWith(root + sep))) {
      throw refused(`the zip holds a path that leaves its folder: ${raw}`);
    }
    mkdirSync(dirname(target), { recursive: true });
    writeFileSync(target, found[raw]!);
    bytes += found[raw]!.length;
  }
  return { files: names.length, bytes };
}

