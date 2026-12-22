import { createHash } from "node:crypto";
import { holdsSecrets } from "@agent-harness/agent";
import { assertNever } from "@agent-harness/core";
import { FileFreshnessKind } from "./Names";
import type { FileFreshness } from "./Types";

export function sha256Hex(text: string): string {
  return createHash("sha256").update(text, "utf8").digest("hex");
}

export function countLines(text: string): number {
  if (text.length === 0) {
    return 0;
  }
  return text.split("\n").length;
}

export function classifyFileFreshness(input: {
  readonly relPath: string;
  readonly indexedSha256: string | null;
  readonly diskText: string | null;
}): FileFreshness {
  if (holdsSecrets(input.relPath)) {
    return {
      kind: FileFreshnessKind.ExcludedSecret,
      relPath: input.relPath,
    };
  }

  if (input.diskText === null) {
    if (input.indexedSha256 !== null) {
      return {
        kind: FileFreshnessKind.DeletedOnDisk,
        relPath: input.relPath,
      };
    }
    return {
      kind: FileFreshnessKind.Unindexed,
      relPath: input.relPath,
      diskText: null,
    };
  }

  if (input.indexedSha256 === null) {
    return {
      kind: FileFreshnessKind.Unindexed,
      relPath: input.relPath,
      diskText: input.diskText,
    };
  }

  const diskSha256 = sha256Hex(input.diskText);
  const lineCount = countLines(input.diskText);
  if (diskSha256 === input.indexedSha256) {
    return {
      kind: FileFreshnessKind.Fresh,
      relPath: input.relPath,
      contentSha256: diskSha256,
      diskText: input.diskText,
      lineCount,
    };
  }

  return {
    kind: FileFreshnessKind.DriftedOnDisk,
    relPath: input.relPath,
    indexedSha256: input.indexedSha256,
    diskSha256,
    diskText: input.diskText,
    lineCount,
  };
}

export function rangesTrustworthy(freshness: FileFreshness): boolean {
  switch (freshness.kind) {
    case FileFreshnessKind.Fresh:
      return true;
    case FileFreshnessKind.DriftedOnDisk:
    case FileFreshnessKind.DeletedOnDisk:
    case FileFreshnessKind.ExcludedSecret:
    case FileFreshnessKind.Unindexed:
      return false;
    default:
      return assertNever(freshness);
  }
}
