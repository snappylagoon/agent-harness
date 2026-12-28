import { assertNever, yamlText } from "@agent-harness/plugin-sdk";
import { mergeLineClusters, numberSourceLines } from "./Budget";
import type { BlastRadiusEntry, BlastRadiusResult, SpineHop } from "./graph/FlowAndImpact";
import { FileFreshnessKind, MAX_EXPLORE_OUTPUT_CHARS } from "./Names";
import type {
  CallerCertainty,
  DynamicBoundary,
  ExploreFileAllocation,
  ExploreFileCandidate,
  FileFreshness,
  MissedFileRow,
  RepoIndexState,
  RgResidualHit,
  SymbolNodeRow,
} from "./Types";

export interface ExploreFileRenderInput {
  readonly candidate: ExploreFileCandidate;
  readonly allocation: ExploreFileAllocation;
  readonly freshness: FileFreshness;
  readonly symbols: readonly SymbolNodeRow[];
}

export interface FormatExploreInput {
  readonly state: string;
  readonly repo: string;
  readonly headSha?: string;
  readonly query: string;
  readonly files: readonly ExploreFileRenderInput[];
  readonly spineHops: readonly SpineHop[];
  readonly dynamicBoundaries: readonly DynamicBoundary[];
  readonly blastSummary?: string;
  readonly maxChars?: number;
}

export interface FormatImpactInput {
  readonly state: string;
  readonly repo: string;
  readonly headSha?: string;
  readonly targetLabel: string;
  readonly targets: readonly SymbolNodeRow[];
  readonly blast: BlastRadiusResult;
  readonly certainty: CallerCertainty;
  readonly dynamicBoundaries: readonly DynamicBoundary[];
  readonly rgResiduals: readonly RgResidualHit[];
  readonly missedCount: number;
}

export interface OutlineFileItem {
  readonly relPath: string;
  readonly language: string;
  readonly importerCount: number;
  readonly symbols: readonly SymbolNodeRow[];
}

export interface FormatOutlineInput {
  readonly state: string;
  readonly repo: string;
  readonly headSha?: string;
  readonly pathPrefix: string;
  readonly files: readonly OutlineFileItem[];
  readonly omittedFiles: number;
}

export interface FormatStatusInput {
  readonly repo: string;
  readonly rootPath: string;
  readonly indexState: RepoIndexState;
  readonly liveHeadSha: string | null;
  readonly missedFiles: readonly MissedFileRow[];
  readonly checkedPaths?: readonly string[];
}

export interface FormatGuidanceInput {
  readonly op: string;
  readonly reason: string;
  readonly message: string;
  readonly availableRepos?: readonly string[];
}

function summarizeSymbolsHeader(symbols: readonly SymbolNodeRow[], relPath: string): string {
  if (symbols.length === 0) return `**\`${relPath}\`**`;
  const labels = symbols.slice(0, 6).map((s) => `${s.name}(${s.kind})`);
  const suffix = symbols.length > 6 ? `, +${symbols.length - 6} more` : "";
  return `**\`${relPath}\`** — ${labels.join(", ")}${suffix}`;
}

function renderActiveExploreFile(item: ExploreFileRenderInput, clusterGapLines: number): string {
  const { candidate, allocation, freshness, symbols } = item;
  const header = summarizeSymbolsHeader(symbols, candidate.relPath);

  if (allocation.skeletonOnly) {
    const lines = symbols.map((s) => `  [L${s.startLine}..L${s.endLine}] ${s.signature || `${s.kind} ${s.name}`}`);
    return `${header} [skeleton]\n${lines.join("\n") || "  (no extracted symbols)"}`;
  }

  switch (freshness.kind) {
    case FileFreshnessKind.DriftedOnDisk: {
      const numbered = numberSourceLines(freshness.diskText, 1);
      if (allocation.allocatedChars > 0 && numbered.length <= allocation.allocatedChars) {
        return `${header} [current disk, drifted from index]\n${numbered}`;
      }
      return `${header} [drifted]\n(changed on disk since index — call file_read directly on this file)`;
    }
    case FileFreshnessKind.DeletedOnDisk:
      return `${header}\n(deleted on disk since index)`;
    case FileFreshnessKind.ExcludedSecret:
      return `${header}\n(excluded secret path)`;
    case FileFreshnessKind.Unindexed:
      return `${header}\n(unindexed file — call file_read directly on this file)`;
    case FileFreshnessKind.Fresh: {
      if (allocation.shipWholeFile) {
        return `${header}\n${numberSourceLines(freshness.diskText, 1)}`;
      }
      const clusters = mergeLineClusters(candidate.spans, clusterGapLines, symbols, freshness.lineCount);
      if (clusters.length === 0) {
        const preview = numberSourceLines(freshness.diskText, 1, Math.min(40, freshness.lineCount));
        return `${header}\n${preview}`;
      }
      const parts: string[] = [];
      let used = 0;
      for (const cluster of clusters) {
        const gapNote =
          cluster.gapBeforeSymbols.length > 0
            ? `... (gap: ${cluster.gapBeforeSymbols
                .slice(0, 5)
                .map((g) => `${g.name} (${candidate.relPath}:${g.line})`)
                .join(", ")}) ...\n`
            : "";
        const slice = numberSourceLines(freshness.diskText, cluster.startLine, cluster.endLine);
        const block = `${gapNote}${slice}`;
        if (parts.length > 0 && allocation.allocatedChars > 0 && used + block.length > allocation.allocatedChars) {
          parts.push(`... (truncated to per-file budget; call file_read on ${candidate.relPath} for remaining lines) ...`);
          break;
        }
        parts.push(block);
        used += block.length + 1;
      }
      return `${header}\n${parts.join("\n")}`;
    }
    default:
      return assertNever(freshness);
  }
}

export function formatExploreOutput(input: FormatExploreInput): string {
  const ceiling = Math.min(MAX_EXPLORE_OUTPUT_CHARS, input.maxChars ?? MAX_EXPLORE_OUTPUT_CHARS);
  const staleFiles = input.files
    .filter((f) => f.freshness.kind === FileFreshnessKind.DriftedOnDisk || f.freshness.kind === FileFreshnessKind.DeletedOnDisk)
    .map((f) => f.candidate.relPath);
  const spineList = input.spineHops.slice(0, 12).map(
    (h) => `${h.from.name} (${h.from.relPath}:${h.edge.callLine || h.from.startLine}) -[${h.edge.kind}]-> ${h.to.name} (${h.to.relPath}:${h.to.startLine})`,
  );
  const dynList = input.dynamicBoundaries.slice(0, 8).map(
    (d) => `${d.form} @ ${d.relPath}:${d.line}${d.staticKey ? ` [${d.staticKey}]` : ""}`,
  );

  const activeItems = input.files.filter((f) => !f.allocation.pointerOnly);
  const pointerItems = [...input.files.filter((f) => f.allocation.pointerOnly)];
  const clusterGap = input.files.length < 150 ? 9 : 12;

  const renderedSections = activeItems.map((item) => ({
    item,
    text: renderActiveExploreFile(item, clusterGap),
  }));

  const buildPointersBlock = (omitted: readonly ExploreFileRenderInput[]): string => {
    if (omitted.length === 0) return "";
    const lines = omitted.slice(0, 20).map((it) => {
      const lead = it.symbols[0];
      const line = lead?.startLine ?? it.candidate.spans[0]?.startLine ?? 1;
      const symLabel = lead ? `${lead.name}` : it.candidate.spans[0]?.symbolName || "file";
      return `- ${symLabel} (${it.candidate.relPath}:${line})`;
    });
    return `\n\nPointers:\n${lines.join("\n")}`;
  };

  let kept = [...renderedSections];
  let dropped: ExploreFileRenderInput[] = [];

  const assemble = (): string => {
    const allOmitted = [...dropped, ...pointerItems];
    const headerYaml = yamlText({
      state: input.state,
      repo: input.repo,
      head_sha: input.headSha ?? null,
      files_shown: kept.length,
      files_omitted: allOmitted.length,
      stale_files: staleFiles,
      spine: spineList,
      dynamic_boundaries: dynList,
      blast_summary: input.blastSummary ?? null,
    });
    const staleBanner =
      staleFiles.length > 0
        ? `\n\nSTALE FILES ON DISK (index line ranges withheld where unsafe): ${staleFiles.join(", ")}`
        : "";
    const body = kept.length > 0 ? `\n\n${kept.map((k) => k.text).join("\n\n")}` : "\n\n(no matching symbols in indexed graph)";
    const pointers = buildPointersBlock(allOmitted);
    return `---\n${headerYaml}\n---${staleBanner}${body}${pointers}`;
  };

  let out = assemble();
  while (out.length > ceiling && kept.length > 1) {
    const popped = kept.pop()!;
    dropped = [popped.item, ...dropped];
    out = assemble();
  }
  if (out.length > ceiling) {
    out = `${out.slice(0, ceiling - 48)}\n... (output clamped at budget ceiling)`;
  }
  return out;
}

function formatBlastGroup(title: string, entries: readonly BlastRadiusEntry[], maxItems = 25): string {
  if (entries.length === 0) return "";
  const lines = entries.slice(0, maxItems).map(
    (e) => `- [d=${e.depth}] ${e.node.name} (${e.node.kind}) — ${e.node.relPath}:${e.callLine || e.node.startLine}`,
  );
  const more = entries.length > maxItems ? `\n- ... +${entries.length - maxItems} more` : "";
  return `\n\n**${title} (${entries.length}):**\n${lines.join("\n")}${more}`;
}

export function formatImpactOutput(input: FormatImpactInput): string {
  const header = yamlText({
    state: input.state,
    repo: input.repo,
    head_sha: input.headSha ?? null,
    target: input.targetLabel,
    matched_symbols: input.targets.map((t) => `${t.name} (${t.relPath}:${t.startLine})`),
    epistemic: {
      tier: input.certainty.tier,
      risk: input.certainty.risk,
      note: input.certainty.note,
    },
    counts: {
      production: input.blast.production.length,
      routes_and_events: input.blast.routesAndEvents.length,
      direct_tests: input.blast.directTests.length,
      indirect_tests: input.blast.indirectTests.length,
      dynamic_boundaries: input.dynamicBoundaries.length,
      rg_residuals: input.rgResiduals.length,
      missed_files: input.missedCount,
    },
  });

  const sections = [
    `---\n${header}\n---`,
    formatBlastGroup("Production callers", input.blast.production),
    formatBlastGroup("Routes & framework wiring", input.blast.routesAndEvents),
    formatBlastGroup("Direct tests", input.blast.directTests),
    formatBlastGroup("Indirect tests", input.blast.indirectTests),
  ];

  if (input.dynamicBoundaries.length > 0) {
    const lines = input.dynamicBoundaries.slice(0, 15).map(
      (b) => `- ${b.form} @ ${b.relPath}:${b.line} — ${b.snippet}`,
    );
    sections.push(`\n\n**Dynamic boundaries (${input.dynamicBoundaries.length}):**\n${lines.join("\n")}`);
  }
  if (input.rgResiduals.length > 0) {
    const lines = input.rgResiduals.slice(0, 15).map((h) => `- ${h.relPath}:${h.line} — ${h.snippet}`);
    sections.push(`\n\n**Lexical rg residuals (${input.rgResiduals.length}):**\n${lines.join("\n")}`);
  }
  return sections.join("");
}

export function formatOutlineOutput(input: FormatOutlineInput): string {
  const header = yamlText({
    state: input.state,
    repo: input.repo,
    head_sha: input.headSha ?? null,
    path: input.pathPrefix || ".",
    files_shown: input.files.length,
    files_omitted: input.omittedFiles,
  });

  const blocks = input.files.map((file) => {
    const imp = file.importerCount > 0 ? ` (${file.importerCount} importers)` : "";
    const syms = file.symbols.slice(0, 20).map(
      (s) => `  - [L${s.startLine}..L${s.endLine}] ${s.isExported ? "export " : ""}${s.signature || `${s.kind} ${s.name}`}`,
    );
    const extra = file.symbols.length > 20 ? `\n  - ... +${file.symbols.length - 20} more` : "";
    return `**\`${file.relPath}\`** [${file.language}]${imp}\n${syms.join("\n") || "  (no symbols)"}${extra}`;
  });

  return `---\n${header}\n---\n\n${blocks.join("\n\n") || "(no indexed files under path)"}`;
}

export function formatStatusOutput(input: FormatStatusInput): string {
  const snap = "snapshot" in input.indexState ? input.indexState.snapshot : null;
  const header = yamlText({
    state: input.indexState.phase,
    repo: input.repo,
    root_path: input.rootPath,
    generation: input.indexState.generation,
    indexed_head_sha: snap?.headSha ?? null,
    live_head_sha: input.liveHeadSha,
    head_drifted: Boolean(snap?.headSha && input.liveHeadSha && snap.headSha !== input.liveHeadSha),
    counts: snap
      ? {
          files: snap.fileCount,
          nodes: snap.nodeCount,
          edges: snap.edgeCount,
          missed: snap.missedCount,
        }
      : null,
    checked_paths: input.checkedPaths ?? null,
  });

  if (input.missedFiles.length === 0) {
    return `---\n${header}\n---\n\nMissed / unparsed files in scope: 0`;
  }
  const lines = input.missedFiles.slice(0, 30).map(
    (m) => `- \`${m.relPath}\` [${m.reason}]${m.detail ? ` — ${m.detail}` : ""}`,
  );
  return `---\n${header}\n---\n\n**Missed files (${input.missedFiles.length}):**\n${lines.join("\n")}`;
}

export function formatGuidanceOutput(input: FormatGuidanceInput): string {
  const header = yamlText({
    state: "guidance",
    op: input.op,
    reason: input.reason,
    ...(input.availableRepos !== undefined ? { available_repos: [...input.availableRepos] } : {}),
  });
  return `---\n${header}\n---\n\n${input.message}`;
}
