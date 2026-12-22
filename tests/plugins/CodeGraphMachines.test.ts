import { describe, expect, test } from "bun:test";
import {
  allocateExploreBudget,
  mergeLineClusters,
  numberSourceLines,
  tierExploreBudget,
} from "../../packages/plugin-code-graph/src/Budget";
import {
  blankCommentsAndStringsPreserveOffsets,
  scanDynamicBoundaries,
} from "../../packages/plugin-code-graph/src/DynamicBoundaries";
import { classifyCallerCertainty } from "../../packages/plugin-code-graph/src/Epistemic";
import {
  classifyFileFreshness,
  countLines,
  rangesTrustworthy,
  sha256Hex,
} from "../../packages/plugin-code-graph/src/Freshness";
import {
  canServeGraph,
  currentSnapshot,
  isIndexBusy,
  newRepoIndex,
  reduceRepoIndex,
} from "../../packages/plugin-code-graph/src/IndexState";
import {
  DynamicBoundaryForm,
  EpistemicTier,
  FileFreshnessKind,
  ImpactRisk,
  MAX_EXPLORE_OUTPUT_CHARS,
  MAX_UNCERTAINTY_NOTE_CHARS,
  RepoIndexEventKind,
  RepoIndexPhase,
} from "../../packages/plugin-code-graph/src/Names";
import type {
  CallerCertaintyInput,
  ExploreFileCandidate,
  IndexSnapshot,
} from "../../packages/plugin-code-graph/src/Types";

const SAMPLE_SNAPSHOT: IndexSnapshot = {
  checkoutId: "chk-1",
  rootPath: "/repo",
  commonGitDir: "/repo/.git",
  headSha: "abc123",
  fileCount: 120,
  nodeCount: 950,
  edgeCount: 2100,
  missedCount: 1,
  builtAt: 1_700_000_000_000,
};

const UPDATED_SNAPSHOT: IndexSnapshot = {
  ...SAMPLE_SNAPSHOT,
  headSha: "def456",
  nodeCount: 960,
  builtAt: 1_700_000_010_000,
};

describe("IndexState machine", () => {
  test("legal build lifecycle, dirty refresh, RefreshFailed preserving snapshot, and CorruptionDetected -> Rebuilding", () => {
    const s0 = newRepoIndex("/repo");
    expect(s0).toEqual({ phase: RepoIndexPhase.Unindexed, checkoutRoot: "/repo", generation: 0 });
    expect(canServeGraph(s0)).toBe(false);
    expect(currentSnapshot(s0)).toBeNull();
    expect(isIndexBusy(s0)).toBe(false);

    const s1 = reduceRepoIndex(s0, {
      kind: RepoIndexEventKind.BuildRequested,
      generation: 1,
      at: 100,
      filesTotal: 50,
    });
    expect(s1.applied).toBe(true);
    expect(s1.state.phase).toBe(RepoIndexPhase.Building);
    expect(isIndexBusy(s1.state)).toBe(true);

    // Stale generation is fenced out
    const stale = reduceRepoIndex(s1.state, {
      kind: RepoIndexEventKind.BuildProgress,
      generation: 0,
      filesDone: 10,
      filesTotal: 50,
    });
    expect(stale.applied).toBe(false);
    expect(stale.state).toBe(s1.state);

    const s2 = reduceRepoIndex(s1.state, {
      kind: RepoIndexEventKind.BuildProgress,
      generation: 1,
      filesDone: 25,
      filesTotal: 50,
    });
    expect(s2.applied).toBe(true);
    if (s2.state.phase === RepoIndexPhase.Building) {
      expect(s2.state.filesDone).toBe(25);
    }

    const s3 = reduceRepoIndex(s2.state, {
      kind: RepoIndexEventKind.BuildSucceeded,
      generation: 1,
      snapshot: SAMPLE_SNAPSHOT,
    });
    expect(s3.applied).toBe(true);
    expect(s3.state.phase).toBe(RepoIndexPhase.Ready);
    expect(canServeGraph(s3.state)).toBe(true);
    expect(currentSnapshot(s3.state)).toEqual(SAMPLE_SNAPSHOT);
    expect(isIndexBusy(s3.state)).toBe(false);

    // Empty dirty paths ignored
    const emptyDirty = reduceRepoIndex(s3.state, {
      kind: RepoIndexEventKind.DirtyDetected,
      generation: 1,
      paths: [],
      at: 200,
    });
    expect(emptyDirty.applied).toBe(false);

    // DirtyDetected moves Ready -> Refreshing and merges unique paths
    const s4 = reduceRepoIndex(s3.state, {
      kind: RepoIndexEventKind.DirtyDetected,
      generation: 2,
      paths: ["src/a.ts"],
      at: 210,
    });
    expect(s4.applied).toBe(true);
    expect(s4.state.phase).toBe(RepoIndexPhase.Refreshing);
    expect(canServeGraph(s4.state)).toBe(true);
    expect(isIndexBusy(s4.state)).toBe(true);

    const s5 = reduceRepoIndex(s4.state, {
      kind: RepoIndexEventKind.DirtyDetected,
      generation: 3,
      paths: ["src/a.ts", "src/b.ts"],
      at: 220,
    });
    expect(s5.applied).toBe(true);
    if (s5.state.phase === RepoIndexPhase.Refreshing) {
      expect(s5.state.dirtyPaths).toEqual(["src/a.ts", "src/b.ts"]);
      expect(s5.state.generation).toBe(3);
    }

    // RefreshFailed preserves last good snapshot and records warning
    const s6 = reduceRepoIndex(s5.state, {
      kind: RepoIndexEventKind.RefreshFailed,
      generation: 3,
      warning: "transient sqlite busy",
    });
    expect(s6.applied).toBe(true);
    expect(s6.state).toEqual({
      phase: RepoIndexPhase.Ready,
      checkoutRoot: "/repo",
      generation: 3,
      snapshot: SAMPLE_SNAPSHOT,
      lastWarning: "transient sqlite busy",
    });

    // CorruptionDetected transitions Ready -> Rebuilding while keeping previousSnapshot
    const s7 = reduceRepoIndex(s6.state, {
      kind: RepoIndexEventKind.CorruptionDetected,
      generation: 4,
      at: 300,
    });
    expect(s7.applied).toBe(true);
    expect(s7.state).toEqual({
      phase: RepoIndexPhase.Rebuilding,
      checkoutRoot: "/repo",
      generation: 4,
      startedAt: 300,
      previousSnapshot: SAMPLE_SNAPSHOT,
    });
    expect(canServeGraph(s7.state)).toBe(false);
    expect(currentSnapshot(s7.state)).toEqual(SAMPLE_SNAPSHOT);
    expect(isIndexBusy(s7.state)).toBe(true);

    // BuildSucceeded from Rebuilding transitions to Ready with new snapshot
    const s8 = reduceRepoIndex(s7.state, {
      kind: RepoIndexEventKind.BuildSucceeded,
      generation: 4,
      snapshot: UPDATED_SNAPSHOT,
    });
    expect(s8.applied).toBe(true);
    expect(currentSnapshot(s8.state)).toEqual(UPDATED_SNAPSHOT);
  });

  test("lock contention and failure recovery via BuildRequested", () => {
    const building = reduceRepoIndex(newRepoIndex("/repo"), {
      kind: RepoIndexEventKind.BuildRequested,
      generation: 1,
      at: 10,
    }).state;

    const contended = reduceRepoIndex(building, {
      kind: RepoIndexEventKind.LockContended,
      generation: 1,
      holderPid: 4321,
      reason: "writer lock held",
    });
    expect(contended.applied).toBe(true);
    expect(contended.state.phase).toBe(RepoIndexPhase.Contended);

    // Same-gen retry allowed from Contended
    const retried = reduceRepoIndex(contended.state, {
      kind: RepoIndexEventKind.BuildRequested,
      generation: 1,
      at: 20,
    });
    expect(retried.applied).toBe(true);
    expect(retried.state.phase).toBe(RepoIndexPhase.Building);

    const failed = reduceRepoIndex(retried.state, {
      kind: RepoIndexEventKind.BuildFailed,
      generation: 1,
      reason: "disk full",
    });
    expect(failed.applied).toBe(true);
    expect(failed.state.phase).toBe(RepoIndexPhase.Failed);
  });
});

describe("Freshness classification", () => {
  const sampleText = "const x = 1;\nconst y = 2;";
  const sampleSha = sha256Hex(sampleText);

  test("countLines handles empty and multi-line inputs", () => {
    expect(countLines("")).toBe(0);
    expect(countLines("single")).toBe(1);
    expect(countLines(sampleText)).toBe(2);
  });

  const cases = [
    {
      name: "matching sha -> Fresh (ranges trustworthy)",
      input: { relPath: "src/index.ts", indexedSha256: sampleSha, diskText: sampleText },
      expectedKind: FileFreshnessKind.Fresh,
      trustworthy: true,
    },
    {
      name: "mismatched sha -> DriftedOnDisk (ranges untrustworthy)",
      input: { relPath: "src/index.ts", indexedSha256: sampleSha, diskText: `${sampleText}\n// edit` },
      expectedKind: FileFreshnessKind.DriftedOnDisk,
      trustworthy: false,
    },
    {
      name: "missing disk text for indexed file -> DeletedOnDisk",
      input: { relPath: "src/removed.ts", indexedSha256: sampleSha, diskText: null },
      expectedKind: FileFreshnessKind.DeletedOnDisk,
      trustworthy: false,
    },
    {
      name: "unindexed file on disk -> Unindexed",
      input: { relPath: "src/new.ts", indexedSha256: null, diskText: sampleText },
      expectedKind: FileFreshnessKind.Unindexed,
      trustworthy: false,
    },
    {
      name: ".env secret file -> ExcludedSecret without exposing diskText",
      input: { relPath: ".env", indexedSha256: sampleSha, diskText: "API_KEY=super-secret" },
      expectedKind: FileFreshnessKind.ExcludedSecret,
      trustworthy: false,
    },
    {
      name: ".env.production secret file with null sha -> ExcludedSecret",
      input: { relPath: "config/.env.production", indexedSha256: null, diskText: "SECRET=1" },
      expectedKind: FileFreshnessKind.ExcludedSecret,
      trustworthy: false,
    },
  ] as const;

  for (const tc of cases) {
    test(tc.name, () => {
      const result = classifyFileFreshness(tc.input);
      expect(result.kind).toBe(tc.expectedKind);
      expect(rangesTrustworthy(result)).toBe(tc.trustworthy);
      if (result.kind === FileFreshnessKind.ExcludedSecret) {
        expect("diskText" in result).toBe(false);
      }
    });
  }
});

describe("Epistemic caller certainty", () => {
  const cases: readonly {
    readonly name: string;
    readonly input: CallerCertaintyInput;
    readonly expectedTier: EpistemicTier;
    readonly expectedRisk: ImpactRisk;
  }[] = [
    {
      name: "unindexed target -> Unverified / Unknown",
      input: {
        targetIndexed: false,
        indexReady: true,
        targetFileFresh: true,
        staticCallerCount: 0,
        unresolvedBoundaryCount: 0,
        missedScopeCount: 0,
        rgResidualCount: 0,
      },
      expectedTier: EpistemicTier.Unverified,
      expectedRisk: ImpactRisk.Unknown,
    },
    {
      name: "0 callers and 0 gaps -> ExactZero / Low",
      input: {
        targetIndexed: true,
        indexReady: true,
        targetFileFresh: true,
        staticCallerCount: 0,
        unresolvedBoundaryCount: 0,
        missedScopeCount: 0,
        rgResidualCount: 0,
      },
      expectedTier: EpistemicTier.ExactZero,
      expectedRisk: ImpactRisk.Low,
    },
    {
      name: "0 static callers with rg residual & dynamic boundaries -> LowerBound / Unknown",
      input: {
        targetIndexed: true,
        indexReady: true,
        targetFileFresh: false,
        staticCallerCount: 0,
        unresolvedBoundaryCount: 3,
        missedScopeCount: 2,
        rgResidualCount: 5,
      },
      expectedTier: EpistemicTier.LowerBound,
      expectedRisk: ImpactRisk.Unknown,
    },
    {
      name: "3 static callers with no gaps -> Exact / Low",
      input: {
        targetIndexed: true,
        indexReady: true,
        targetFileFresh: true,
        staticCallerCount: 3,
        unresolvedBoundaryCount: 0,
        missedScopeCount: 0,
        rgResidualCount: 0,
      },
      expectedTier: EpistemicTier.Exact,
      expectedRisk: ImpactRisk.Low,
    },
    {
      name: "3 static callers with dynamic boundary bumps Low -> Medium on LowerBound",
      input: {
        targetIndexed: true,
        indexReady: true,
        targetFileFresh: true,
        staticCallerCount: 3,
        unresolvedBoundaryCount: 2,
        missedScopeCount: 0,
        rgResidualCount: 1,
      },
      expectedTier: EpistemicTier.LowerBound,
      expectedRisk: ImpactRisk.Medium,
    },
    {
      name: "60 static callers -> Critical",
      input: {
        targetIndexed: true,
        indexReady: true,
        targetFileFresh: true,
        staticCallerCount: 60,
        unresolvedBoundaryCount: 4,
        missedScopeCount: 1,
        rgResidualCount: 8,
      },
      expectedTier: EpistemicTier.LowerBound,
      expectedRisk: ImpactRisk.Critical,
    },
  ];

  for (const tc of cases) {
    test(tc.name, () => {
      const res = classifyCallerCertainty(tc.input);
      expect(res.tier).toBe(tc.expectedTier);
      expect(res.risk).toBe(tc.expectedRisk);
      expect(res.note.length).toBeLessThanOrEqual(MAX_UNCERTAINTY_NOTE_CHARS);
      expect(res.note.length).toBeGreaterThan(0);
    });
  }
});

describe("Budget tiers, proportional allocator, line clusters, and line numbering", () => {
  test("tierExploreBudget scales across repo sizes and enforces 22k ceiling", () => {
    const small = tierExploreBudget(80);
    const medium = tierExploreBudget(300);
    const large = tierExploreBudget(1_200);

    expect(small.maxOutputChars).toBe(12_000);
    expect(small.defaultMaxFiles).toBe(4);
    expect(small.excludeTestsByDefault).toBe(true);

    expect(medium.maxOutputChars).toBe(17_000);
    expect(medium.defaultMaxFiles).toBe(5);

    expect(large.maxOutputChars).toBe(MAX_EXPLORE_OUTPUT_CHARS);
    expect(large.maxOutputChars).toBeLessThanOrEqual(22_000);
    expect(large.defaultMaxFiles).toBe(8);
    expect(large.excludeTestsByDefault).toBe(false);
  });

  test("allocateExploreBudget applies 15% cliff pointer-only, 60% whole-file buy, and stays under ceiling", () => {
    const tier = tierExploreBudget(800);
    const candidates: readonly ExploreFileCandidate[] = [
      {
        relPath: "src/spine.ts",
        score: 100,
        isSpine: true,
        skeletonOnly: false,
        totalBytes: 5_000,
        spans: [],
      },
      {
        relPath: "src/helper.ts",
        score: 60,
        isSpine: false,
        skeletonOnly: false,
        totalBytes: 2_800,
        spans: [],
      },
      {
        relPath: "src/noise.ts",
        score: 10, // < 15% of topScore (100) and !isSpine -> pointerOnly
        isSpine: false,
        skeletonOnly: false,
        totalBytes: 1_500,
        spans: [],
      },
    ];

    const allocations = allocateExploreBudget(candidates, tier);
    expect(allocations).toHaveLength(3);

    const spine = allocations.find((a) => a.relPath === "src/spine.ts")!;
    const helper = allocations.find((a) => a.relPath === "src/helper.ts")!;
    const noise = allocations.find((a) => a.relPath === "src/noise.ts")!;

    expect(spine.pointerOnly).toBe(false);
    expect(spine.shipWholeFile).toBe(true);

    expect(helper.pointerOnly).toBe(false);
    expect(helper.shipWholeFile).toBe(true);

    expect(noise).toEqual({
      relPath: "src/noise.ts",
      allocatedChars: 0,
      shipWholeFile: false,
      skeletonOnly: false,
      pointerOnly: true,
    });

    const totalChars = allocations.reduce((sum, a) => sum + a.allocatedChars, 0);
    expect(totalChars).toBeLessThanOrEqual(tier.maxOutputChars);
    expect(totalChars).toBeLessThan(22_000);
  });

  test("mergeLineClusters expands context, merges nearby spans, and populates gapBeforeSymbols", () => {
    const clusters = mergeLineClusters(
      [
        { startLine: 5, endLine: 8, symbolName: "alpha", isSpine: true },
        { startLine: 14, endLine: 16, symbolName: "beta", isSpine: false },
        { startLine: 40, endLine: 45, symbolName: "omega", isSpine: true },
      ],
      7,
      [
        { name: "alpha", startLine: 5, endLine: 8 },
        { name: "beta", startLine: 14, endLine: 16 },
        { name: "skippedMiddle", startLine: 25, endLine: 32 },
        { name: "omega", startLine: 40, endLine: 45 },
      ],
      50,
    );

    expect(clusters).toEqual([
      {
        startLine: 3,
        endLine: 18,
        symbolNames: ["alpha", "beta"],
        gapBeforeSymbols: [],
      },
      {
        startLine: 38,
        endLine: 47,
        symbolNames: ["omega"],
        gapBeforeSymbols: [{ name: "skippedMiddle", line: 25 }],
      },
    ]);
  });

  test("numberSourceLines formats 1-based inclusive slice like cat -n", () => {
    const src = ["line-one", "line-two", "line-three", "line-four"].join("\n");
    expect(numberSourceLines(src, 2, 3)).toBe("2\tline-two\n3\tline-three");
    expect(numberSourceLines("", 1, 5)).toBe("");
  });
});

describe("DynamicBoundaries scanner", () => {
  test("blankCommentsAndStringsPreserveOffsets preserves exact length and newlines", () => {
    const raw = [
      "// import(fakeComment)",
      "# dispatch('hash_comment')",
      'const msg = "bus.emit(\'inside_string\')";',
      "/* Reflect.apply(fn, null, [])",
      "   still in block comment */",
      "bus.emit('real.event', payload);",
    ].join("\n");

    const blanked = blankCommentsAndStringsPreserveOffsets(raw);
    expect(blanked.length).toBe(raw.length);
    for (let i = 0; i < raw.length; i++) {
      if (raw[i] === "\n") {
        expect(blanked[i]).toBe("\n");
      }
    }
  });

  test("ignores patterns inside comments/strings and extracts static keys on real code", () => {
    const bodyText = [
      "function run(ctx, handlers, modName) {",
      "  // handlers['ignored']() and import(ignoredComment)",
      "  /* ctx.tools.get('ignoredBlock') */",
      '  const text = "bus.emit(\'ignored.string\') + Reflect.apply(a, b, c)";',
      "  handlers['onReady'](ctx);",
      "  handlers[dynamicKey](ctx);",
      "  await import('./static-mod');",
      "  await import(modName);",
      "  Reflect.apply(targetFn, this, args);",
      "  bus.emit('order.created', order);",
      "  hooks.dispatch(HookEvent.ToolCall, event);",
      "  const svc = ctx.services.get('auth');",
      "}",
    ].join("\n");

    const boundaries = scanDynamicBoundaries({
      relPath: "src/runner.ts",
      symbolName: "run",
      startLine: 100,
      bodyText,
    });

    expect(boundaries).toEqual([
      {
        relPath: "src/runner.ts",
        symbolName: "run",
        line: 104,
        form: DynamicBoundaryForm.ComputedCall,
        snippet: "handlers['onReady'](ctx);",
        staticKey: "onReady",
      },
      {
        relPath: "src/runner.ts",
        symbolName: "run",
        line: 105,
        form: DynamicBoundaryForm.ComputedCall,
        snippet: "handlers[dynamicKey](ctx);",
        staticKey: null,
      },
      {
        relPath: "src/runner.ts",
        symbolName: "run",
        line: 107,
        form: DynamicBoundaryForm.DynamicImport,
        snippet: "await import(modName);",
        staticKey: null,
      },
      {
        relPath: "src/runner.ts",
        symbolName: "run",
        line: 108,
        form: DynamicBoundaryForm.Reflection,
        snippet: "Reflect.apply(targetFn, this, args);",
        staticKey: null,
      },
      {
        relPath: "src/runner.ts",
        symbolName: "run",
        line: 109,
        form: DynamicBoundaryForm.EventBus,
        snippet: "bus.emit('order.created', order);",
        staticKey: "order.created",
      },
      {
        relPath: "src/runner.ts",
        symbolName: "run",
        line: 110,
        form: DynamicBoundaryForm.EventBus,
        snippet: "hooks.dispatch(HookEvent.ToolCall, event);",
        staticKey: "HookEvent.ToolCall",
      },
      {
        relPath: "src/runner.ts",
        symbolName: "run",
        line: 111,
        form: DynamicBoundaryForm.RegistryLookup,
        snippet: "const svc = ctx.services.get('auth');",
        staticKey: "auth",
      },
    ]);
  });
});
