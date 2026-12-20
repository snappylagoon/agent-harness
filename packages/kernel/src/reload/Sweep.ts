import { readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";

export type SweepReport = {
  readonly removedFiles: number;
  readonly removedBytes: number;
  readonly rssBeforeMb: number;
  readonly rssAfterMb: number;
  readonly recycle: string | undefined;
};

export type SweepInput = {
  readonly cacheDir: string;
  readonly keep: ReadonlySet<string>;
  readonly swaps: number;
  readonly baseRss: number;
  readonly maxSwapsBeforeRecycle: number;
  readonly maxRssGrowthMb: number | undefined;
};

const mb = (bytes: number): number => Math.round(bytes / 1e5) / 10;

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
      }
    }
  } catch {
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
