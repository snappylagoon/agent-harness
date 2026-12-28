import type {
  DynamicBoundaryForm,
  EdgeKind,
  EdgeProvenance,
  EpistemicTier,
  FileFreshnessKind,
  ImpactRisk,
  MissedReason,
  ParseStatus,
  RepoIndexEventKind,
  RepoIndexPhase,
  SymbolKind,
} from "./Names";

export interface StepResult<TState> {
  readonly state: TState;
  readonly applied: boolean;
}

export interface IndexSnapshot {
  readonly checkoutId: string;
  readonly rootPath: string;
  readonly commonGitDir: string | null;
  readonly headSha: string | null;
  readonly fileCount: number;
  readonly nodeCount: number;
  readonly edgeCount: number;
  readonly missedCount: number;
  readonly builtAt: number;
}

export type RepoIndexState =
  | { readonly phase: typeof RepoIndexPhase.Unindexed; readonly checkoutRoot: string; readonly generation: number }
  | {
      readonly phase: typeof RepoIndexPhase.Building;
      readonly checkoutRoot: string;
      readonly generation: number;
      readonly startedAt: number;
      readonly filesDone: number;
      readonly filesTotal: number;
    }
  | {
      readonly phase: typeof RepoIndexPhase.Ready;
      readonly checkoutRoot: string;
      readonly generation: number;
      readonly snapshot: IndexSnapshot;
      readonly lastWarning: string | null;
    }
  | {
      readonly phase: typeof RepoIndexPhase.Refreshing;
      readonly checkoutRoot: string;
      readonly generation: number;
      readonly snapshot: IndexSnapshot;
      readonly dirtyPaths: readonly string[];
      readonly startedAt: number;
    }
  | {
      readonly phase: typeof RepoIndexPhase.Rebuilding;
      readonly checkoutRoot: string;
      readonly generation: number;
      readonly startedAt: number;
      readonly previousSnapshot: IndexSnapshot | null;
    }
  | {
      readonly phase: typeof RepoIndexPhase.Contended;
      readonly checkoutRoot: string;
      readonly generation: number;
      readonly holderPid: number | null;
      readonly reason: string;
    }
  | {
      readonly phase: typeof RepoIndexPhase.Failed;
      readonly checkoutRoot: string;
      readonly generation: number;
      readonly reason: string;
    };

export type RepoIndexEvent =
  | { readonly kind: typeof RepoIndexEventKind.BuildRequested; readonly generation: number; readonly at: number; readonly filesTotal?: number }
  | { readonly kind: typeof RepoIndexEventKind.BuildProgress; readonly generation: number; readonly filesDone: number; readonly filesTotal: number }
  | { readonly kind: typeof RepoIndexEventKind.BuildSucceeded; readonly generation: number; readonly snapshot: IndexSnapshot }
  | { readonly kind: typeof RepoIndexEventKind.BuildFailed; readonly generation: number; readonly reason: string }
  | { readonly kind: typeof RepoIndexEventKind.LockContended; readonly generation: number; readonly holderPid: number | null; readonly reason: string }
  | { readonly kind: typeof RepoIndexEventKind.DirtyDetected; readonly generation: number; readonly paths: readonly string[]; readonly at: number }
  | { readonly kind: typeof RepoIndexEventKind.RefreshSucceeded; readonly generation: number; readonly snapshot: IndexSnapshot }
  | { readonly kind: typeof RepoIndexEventKind.RefreshFailed; readonly generation: number; readonly warning: string }
  | { readonly kind: typeof RepoIndexEventKind.CorruptionDetected; readonly generation: number; readonly at: number };

export type FileFreshness =
  | { readonly kind: typeof FileFreshnessKind.Fresh; readonly relPath: string; readonly contentSha256: string; readonly diskText: string; readonly lineCount: number }
  | { readonly kind: typeof FileFreshnessKind.DriftedOnDisk; readonly relPath: string; readonly indexedSha256: string; readonly diskSha256: string; readonly diskText: string; readonly lineCount: number }
  | { readonly kind: typeof FileFreshnessKind.DeletedOnDisk; readonly relPath: string }
  | { readonly kind: typeof FileFreshnessKind.ExcludedSecret; readonly relPath: string }
  | { readonly kind: typeof FileFreshnessKind.Unindexed; readonly relPath: string; readonly diskText: string | null };

export interface CallerCertaintyInput {
  readonly targetIndexed: boolean;
  readonly indexReady: boolean;
  readonly targetFileFresh: boolean;
  readonly staticCallerCount: number;
  readonly unresolvedBoundaryCount: number;
  readonly missedScopeCount: number;
  readonly rgResidualCount: number;
}

export interface CallerCertainty {
  readonly tier: EpistemicTier;
  readonly risk: ImpactRisk;
  readonly note: string;
}

export interface DynamicBoundary {
  readonly relPath: string;
  readonly symbolName: string;
  readonly line: number;
  readonly form: DynamicBoundaryForm;
  readonly snippet: string;
  readonly staticKey: string | null;
}

export interface ExtractedSymbol {
  readonly localId: string;
  readonly kind: SymbolKind;
  readonly name: string;
  readonly qualifiedName: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly signature: string;
  readonly docstring: string | null;
  readonly returnType: string | null;
  readonly parentLocalId: string | null;
  readonly isExported: boolean;
}

export interface ExtractedImport {
  readonly specifier: string;
  readonly importedName: string;
  readonly localAlias: string;
  readonly isReExport: boolean;
  readonly isDynamic: boolean;
  readonly line: number;
}

export interface ExtractedRef {
  readonly fromLocalId: string | null;
  readonly refName: string;
  readonly receiverHint: string | null;
  readonly kind: EdgeKind;
  readonly line: number;
}

export interface ExtractedFile {
  readonly language: string;
  readonly parseStatus: ParseStatus;
  readonly lineCount: number;
  readonly surfaceSha: string;
  readonly refBloomHex: string;
  readonly symbols: readonly ExtractedSymbol[];
  readonly imports: readonly ExtractedImport[];
  readonly refs: readonly ExtractedRef[];
  readonly parseError?: string;
}

export interface LanguageExtractor {
  readonly languages: readonly string[];
  extract(relPath: string, content: string, language: string): ExtractedFile;
}

export interface SymbolNodeRow {
  readonly checkoutId: string;
  readonly nodeId: string;
  readonly kind: SymbolKind;
  readonly name: string;
  readonly nameLower: string;
  readonly qualifiedName: string;
  readonly relPath: string;
  readonly language: string;
  readonly startLine: number;
  readonly endLine: number;
  readonly signature: string;
  readonly docstring: string | null;
  readonly returnType: string | null;
  readonly isExported: boolean;
}

export interface SymbolEdgeRow {
  readonly checkoutId: string;
  readonly sourceId: string;
  readonly targetId: string;
  readonly kind: EdgeKind;
  readonly provenance: EdgeProvenance;
  readonly confidence: number;
  readonly callLine: number;
}

export interface UnresolvedRefRow {
  readonly checkoutId: string;
  readonly fromNodeId: string;
  readonly refName: string;
  readonly refKind: EdgeKind;
  readonly receiverHint: string | null;
  readonly nameTail: string;
  readonly relPath: string;
  readonly callLine: number;
}

export interface MissedFileRow {
  readonly checkoutId: string;
  readonly relPath: string;
  readonly reason: MissedReason;
  readonly detail: string | null;
}

export interface CheckoutFileRow {
  readonly checkoutId: string;
  readonly relPath: string;
  readonly contentSha256: string;
  readonly sizeBytes: number;
  readonly mtimeMs: number;
  readonly language: string;
  readonly isGenerated: boolean;
  readonly isTest: boolean;
}

export interface SynthesizerContext {
  readonly checkoutId: string;
  readonly nodes: readonly SymbolNodeRow[];
  readonly edges: readonly SymbolEdgeRow[];
  readonly unresolvedRefs: readonly UnresolvedRefRow[];
  readonly fileTexts: ReadonlyMap<string, string>;
}

export interface GraphSynthesizer {
  readonly id: string;
  synthesize(context: SynthesizerContext): readonly SymbolEdgeRow[];
}

export interface ExploreBudgetTier {
  readonly maxOutputChars: number;
  readonly defaultMaxFiles: number;
  readonly maxCharsPerFile: number;
  readonly clusterGapLines: number;
  readonly excludeTestsByDefault: boolean;
}

export interface LineSpan {
  readonly startLine: number;
  readonly endLine: number;
  readonly symbolName: string;
  readonly isSpine: boolean;
}

export interface ExploreCluster {
  readonly startLine: number;
  readonly endLine: number;
  readonly symbolNames: readonly string[];
  readonly gapBeforeSymbols: readonly { readonly name: string; readonly line: number }[];
}

export interface ExploreFileCandidate {
  readonly relPath: string;
  readonly score: number;
  readonly isSpine: boolean;
  readonly skeletonOnly: boolean;
  readonly totalBytes: number;
  readonly spans: readonly LineSpan[];
}

export interface ExploreFileAllocation {
  readonly relPath: string;
  readonly allocatedChars: number;
  readonly shipWholeFile: boolean;
  readonly skeletonOnly: boolean;
  readonly pointerOnly: boolean;
}

export interface RgResidualHit {
  readonly relPath: string;
  readonly line: number;
  readonly snippet: string;
}
