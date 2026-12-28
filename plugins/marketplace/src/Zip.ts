import { mkdirSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, resolve, sep } from "node:path";

import { unzipSync } from "fflate";

import { MarketplaceError, MarketplaceErrorCode } from "./Store";

export interface IZipLimits {
  readonly zipBytes: number;
  readonly entries: number;
  readonly fileBytes: number;
  readonly totalBytes: number;
}

export const ZIP_LIMITS: IZipLimits = { zipBytes: 100 * 1024 * 1024, entries: 20_000, fileBytes: 50 * 1024 * 1024, totalBytes: 300 * 1024 * 1024 };

const refused = (message: string): MarketplaceError => new MarketplaceError(MarketplaceErrorCode.Invalid, message);

export const looksLikeZip = (data: Uint8Array): boolean => data.length >= 4 && data[0] === 0x50 && data[1] === 0x4b;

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

