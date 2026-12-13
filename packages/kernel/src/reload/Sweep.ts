import { readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";

export type SweepReport = {
  /** stale bundle files deleted from the cache folder */
  readonly removedFiles: number;
  readonly removedBytes: number;
  /** RSS (MB) before the sweep's collection and after it */
  readonly rssBeforeMb: number;
  readonly rssAfterMb: number;
  /** a recycle (start a new process, hand the state over) is advised, and why */
  readonly recycle: string | undefined;
};

export type SweepInput = {
  readonly cacheDir: string;
  /** bundle files still in use: never deleted */
  readonly keep: ReadonlySet<string>;
  readonly swaps: number;
  readonly baseRss: number;
  readonly maxSwapsBeforeRecycle: number;
  readonly maxRssGrowthMb: number | undefined;
};

const mb = (bytes: number): number => Math.round(bytes / 1e5) / 10;

/**
 * The sweep that works on Bun: (a) delete every bundle in the cache folder that no mounted plugin runs from, (b) force a
 * full collection. Step (b) can free the old plugin code only because bundles are CommonJS evaluated from text, so nothing
 * but the exports object refers to them; ESM imports would stay in Bun's registry for good (docs/RELOAD.md).
 */
export function sweepCache(input: SweepInput): SweepReport {
  let removedFiles = 0;
  let removedBytes = 0;
  try {
    for (const name of readdirSync(input.cacheDir)) {
      const path = join(input.cacheDir, name);
      if (!name.endsWith(".cjs") || input.keep.has(path)) {
        continue;
      }
      try {
        removedBytes += statSync(path).size;
        unlinkSync(path);
        removedFiles += 1;
      } catch {
        // already gone, or held open by another process: the next sweep retries
      }
    }
  } catch {
    // no cache folder yet: nothing to sweep
  }
  const rssBeforeMb = mb(process.memoryUsage().rss);
  Bun.gc(true);
  const rssAfterMb = mb(process.memoryUsage().rss);
  const growth = rssAfterMb - mb(input.baseRss);
  const recycle =
    input.swaps >= input.maxSwapsBeforeRecycle
      ? `${input.swaps} swaps reached maxSwapsBeforeRecycle (${input.maxSwapsBeforeRecycle})`
      : input.maxRssGrowthMb !== undefined && growth > input.maxRssGrowthMb
        ? `RSS grew ${growth} MB past the start, over maxRssGrowthMb (${input.maxRssGrowthMb})`
        : undefined;
  return { removedFiles, removedBytes, rssBeforeMb, rssAfterMb, recycle };
}
