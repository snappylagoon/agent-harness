import { MAX_EXPLORE_OUTPUT_CHARS } from "./Names";
import type {
  ExploreBudgetTier,
  ExploreCluster,
  ExploreFileAllocation,
  ExploreFileCandidate,
  LineSpan,
} from "./Types";

const DEFAULT_HEADER_RESERVE_CHARS = 1_600;
const MIN_ACTIVE_FILE_CHARS = 700;
const CLIFF_SCORE_RATIO = 0.15;
const WHOLE_FILE_BUY_RATIO = 0.6;
const CONTEXT_PAD_LINES = 2;

export function tierExploreBudget(repoFileCount: number): ExploreBudgetTier {
  if (repoFileCount < 150) {
    return {
      maxOutputChars: 12_000,
      defaultMaxFiles: 4,
      maxCharsPerFile: 3_800,
      clusterGapLines: 7,
      excludeTestsByDefault: true,
    };
  }
  if (repoFileCount < 500) {
    return {
      maxOutputChars: 17_000,
      defaultMaxFiles: 5,
      maxCharsPerFile: 4_500,
      clusterGapLines: 9,
      excludeTestsByDefault: true,
    };
  }
  return {
    maxOutputChars: MAX_EXPLORE_OUTPUT_CHARS,
    defaultMaxFiles: 8,
    maxCharsPerFile: 6_500,
    clusterGapLines: 12,
    excludeTestsByDefault: false,
  };
}

export function allocateExploreBudget(
  candidates: readonly ExploreFileCandidate[],
  tier: ExploreBudgetTier,
  maxFiles?: number,
  headerReserveChars?: number,
): readonly ExploreFileAllocation[] {
  if (candidates.length === 0) {
    return [];
  }

  const sorted = [...candidates].sort((a, b) => {
    const spineDiff = (b.isSpine ? 1 : 0) - (a.isSpine ? 1 : 0);
    if (spineDiff !== 0) {
      return spineDiff;
    }
    if (b.score !== a.score) {
      return b.score - a.score;
    }
    return a.relPath.localeCompare(b.relPath);
  });

  let topScore = 0;
  for (const candidate of sorted) {
    if (candidate.score > topScore) {
      topScore = candidate.score;
    }
  }

  const reserve = Math.max(0, headerReserveChars ?? DEFAULT_HEADER_RESERVE_CHARS);
  const distributableBudget = Math.max(0, tier.maxOutputChars - reserve);
  const maxAffordableActive =
    distributableBudget >= MIN_ACTIVE_FILE_CHARS
      ? Math.floor(distributableBudget / MIN_ACTIVE_FILE_CHARS)
      : distributableBudget > 0
        ? 1
        : 0;
  const effectiveMaxFiles = Math.min(Math.max(0, maxFiles ?? tier.defaultMaxFiles), maxAffordableActive);

  const activeIndices: number[] = [];
  const isActive = new Array<boolean>(sorted.length).fill(false);

  for (let i = 0; i < sorted.length; i++) {
    const candidate = sorted[i]!;
    if (activeIndices.length >= effectiveMaxFiles) {
      continue;
    }
    const belowCliff = !candidate.isSpine && (topScore <= 0 || candidate.score < topScore * CLIFF_SCORE_RATIO);
    if (belowCliff) {
      continue;
    }
    isActive[i] = true;
    activeIndices.push(i);
  }

  const allocations = new Array<number>(sorted.length).fill(0);
  const shipWhole = new Array<boolean>(sorted.length).fill(false);

  if (activeIndices.length > 0 && distributableBudget > 0) {
    const perFileCap = Math.max(0, tier.maxCharsPerFile);
    const perFileFloor = Math.min(
      perFileCap,
      MIN_ACTIVE_FILE_CHARS,
      Math.floor(distributableBudget / activeIndices.length),
    );
    const weights = new Array<number>(sorted.length).fill(0);
    const locked = new Array<boolean>(sorted.length).fill(false);

    let remaining = distributableBudget;
    for (const idx of activeIndices) {
      const candidate = sorted[idx]!;
      weights[idx] = Math.max(1e-6, candidate.score) * (candidate.isSpine ? 2 : 1);
      allocations[idx] = perFileFloor;
      remaining -= perFileFloor;
      if (allocations[idx]! >= perFileCap) {
        locked[idx] = true;
      }
    }

    while (remaining > 0) {
      let unlockedWeight = 0;
      const unlocked: number[] = [];
      for (const idx of activeIndices) {
        if (!locked[idx]) {
          unlocked.push(idx);
          unlockedWeight += weights[idx]!;
        }
      }
      if (unlocked.length === 0 || unlockedWeight <= 0) {
        break;
      }

      let distributedThisPass = 0;
      let hitCap = false;
      for (const idx of unlocked) {
        const share = Math.floor((remaining * weights[idx]!) / unlockedWeight);
        const room = perFileCap - allocations[idx]!;
        if (share >= room) {
          allocations[idx] = perFileCap;
          locked[idx] = true;
          distributedThisPass += room;
          hitCap = true;
        } else {
          allocations[idx] = allocations[idx]! + share;
          distributedThisPass += share;
        }
      }
      remaining -= distributedThisPass;

      if (!hitCap) {
        for (const idx of unlocked) {
          if (remaining <= 0) {
            break;
          }
          if (allocations[idx]! < perFileCap) {
            allocations[idx] = allocations[idx]! + 1;
            remaining -= 1;
          }
        }
        break;
      }
    }

    // Whole-file buy pass 1: files whose totalBytes <= current allocation free up surplus chars.
    const pendingWholeUpgrades: number[] = [];
    for (const idx of activeIndices) {
      const candidate = sorted[idx]!;
      const currentAlloc = allocations[idx]!;
      const eligibleWhole =
        !candidate.skeletonOnly &&
        candidate.totalBytes > 0 &&
        currentAlloc >= candidate.totalBytes * WHOLE_FILE_BUY_RATIO &&
        candidate.totalBytes <= tier.maxCharsPerFile;
      if (!eligibleWhole) {
        continue;
      }
      if (candidate.totalBytes <= currentAlloc) {
        allocations[idx] = candidate.totalBytes;
        shipWhole[idx] = true;
      } else {
        pendingWholeUpgrades.push(idx);
      }
    }

    let totalAllocated = 0;
    for (const idx of activeIndices) {
      totalAllocated += allocations[idx]!;
    }

    // Whole-file buy pass 2: upgrade remaining eligible files while clamping total <= tier.maxOutputChars.
    for (const idx of pendingWholeUpgrades) {
      const candidate = sorted[idx]!;
      const currentAlloc = allocations[idx]!;
      const delta = candidate.totalBytes - currentAlloc;
      const availableHeadroom = tier.maxOutputChars - totalAllocated;
      if (delta <= availableHeadroom) {
        allocations[idx] = candidate.totalBytes;
        shipWhole[idx] = true;
        totalAllocated += delta;
        continue;
      }

      // Attempt to reclaim chars above floor from lower-priority non-whole active files.
      let needed = delta - Math.max(0, availableHeadroom);
      let reclaimable = 0;
      for (let rev = activeIndices.length - 1; rev >= 0; rev--) {
        const donorIdx = activeIndices[rev]!;
        if (donorIdx === idx || shipWhole[donorIdx]) {
          continue;
        }
        reclaimable += Math.max(0, allocations[donorIdx]! - perFileFloor);
      }

      if (reclaimable >= needed) {
        for (let rev = activeIndices.length - 1; rev >= 0 && needed > 0; rev--) {
          const donorIdx = activeIndices[rev]!;
          if (donorIdx === idx || shipWhole[donorIdx]) {
            continue;
          }
          const donorSpare = Math.max(0, allocations[donorIdx]! - perFileFloor);
          const take = Math.min(donorSpare, needed);
          allocations[donorIdx] = allocations[donorIdx]! - take;
          totalAllocated -= take;
          needed -= take;
        }
        allocations[idx] = candidate.totalBytes;
        shipWhole[idx] = true;
        totalAllocated += delta;
      }
    }
  }

  return sorted.map((candidate, i) => {
    if (!isActive[i]) {
      return {
        relPath: candidate.relPath,
        allocatedChars: 0,
        shipWholeFile: false,
        skeletonOnly: candidate.skeletonOnly,
        pointerOnly: true,
      };
    }
    return {
      relPath: candidate.relPath,
      allocatedChars: allocations[i]!,
      shipWholeFile: shipWhole[i]!,
      skeletonOnly: candidate.skeletonOnly,
      pointerOnly: false,
    };
  });
}

export function mergeLineClusters(
  spans: readonly LineSpan[],
  gapLines: number,
  allFileSymbols?: readonly { readonly name: string; readonly startLine: number; readonly endLine: number }[],
  totalLines?: number,
): readonly ExploreCluster[] {
  if (spans.length === 0) {
    return [];
  }

  const maxLine = totalLines !== undefined && totalLines > 0 ? totalLines : Number.POSITIVE_INFINITY;
  const expanded = spans
    .map((span) => {
      const startLine = Math.min(Math.max(1, span.startLine - CONTEXT_PAD_LINES), maxLine);
      const endLine = Math.max(startLine, Math.min(span.endLine + CONTEXT_PAD_LINES, maxLine));
      return {
        startLine,
        endLine,
        symbolName: span.symbolName,
      };
    })
    .sort((a, b) => a.startLine - b.startLine || a.endLine - b.endLine);

  const rawClusters: { startLine: number; endLine: number; symbolNames: string[] }[] = [];
  for (const item of expanded) {
    const prev = rawClusters[rawClusters.length - 1];
    if (!prev || item.startLine - prev.endLine > gapLines) {
      rawClusters.push({
        startLine: item.startLine,
        endLine: item.endLine,
        symbolNames: item.symbolName ? [item.symbolName] : [],
      });
    } else {
      prev.endLine = Math.max(prev.endLine, item.endLine);
      if (item.symbolName && !prev.symbolNames.includes(item.symbolName)) {
        prev.symbolNames.push(item.symbolName);
      }
    }
  }

  const sortedSymbols = allFileSymbols
    ? [...allFileSymbols].sort((a, b) => a.startLine - b.startLine || a.name.localeCompare(b.name))
    : [];

  return rawClusters.map((cluster, idx) => {
    if (idx === 0 || sortedSymbols.length === 0) {
      return {
        startLine: cluster.startLine,
        endLine: cluster.endLine,
        symbolNames: cluster.symbolNames,
        gapBeforeSymbols: [],
      };
    }

    const prevEnd = rawClusters[idx - 1]!.endLine;
    const seen = new Set<string>();
    const gapBeforeSymbols: { readonly name: string; readonly line: number }[] = [];
    for (const sym of sortedSymbols) {
      if (sym.startLine > prevEnd && sym.startLine < cluster.startLine) {
        const key = `${sym.name}:${sym.startLine}`;
        if (!seen.has(key)) {
          seen.add(key);
          gapBeforeSymbols.push({ name: sym.name, line: sym.startLine });
        }
      }
    }

    return {
      startLine: cluster.startLine,
      endLine: cluster.endLine,
      symbolNames: cluster.symbolNames,
      gapBeforeSymbols,
    };
  });
}

export function numberSourceLines(text: string, startLine: number, endLine?: number): string {
  if (text.length === 0) {
    return "";
  }
  const lines = text.split("\n");
  const from = Math.max(1, startLine);
  const to = Math.min(lines.length, endLine ?? lines.length);
  if (from > to || from > lines.length) {
    return "";
  }

  const out: string[] = [];
  for (let lineNum = from; lineNum <= to; lineNum++) {
    out.push(`${lineNum}\t${lines[lineNum - 1]!}`);
  }
  return out.join("\n");
}
