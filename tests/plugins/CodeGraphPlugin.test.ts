import { afterEach, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";

import { bootHarness, definePlugin, PluginCapability, type IKernel } from "@agent-harness/kernel";
import * as codeGraphModule from "@agent-harness/plugin-code-graph";
import * as codeGraphEntry from "@agent-harness/plugin-code-graph/CodeGraph";
import {
  CODE_GRAPH_PLUGIN,
  CODE_GRAPH_TOOL,
  CodeGraphOp,
  FileFreshnessKind,
  formatExploreOutput,
  MAX_EXPLORE_OUTPUT_CHARS,
  SymbolKind,
} from "@agent-harness/plugin-code-graph";

const tempDirs: string[] = [];
const kernels: IKernel[] = [];

function makeTempDir(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(async () => {
  while (kernels.length > 0) {
    const k = kernels.pop()!;
    await k.dispose();
  }
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    try {
      rmSync(dir, { recursive: true, force: true });
    } catch {
      // ignore Windows cleanup race
    }
  }
});

function createMultiFileFixture(): string {
  const root = makeTempDir("cg-plugin-fixture-");
  mkdirSync(join(root, "src"), { recursive: true });
  mkdirSync(join(root, "tests"), { recursive: true });

  writeFileSync(
    join(root, "src", "TokenStore.ts"),
    [
      "export class TokenStore {",
      "  private readonly records = new Map<string, string>();",
      "",
      "  saveToken(userId: string, token: string): void {",
      "    this.records.set(userId, token);",
      "  }",
      "",
      "  verifyToken(token: string): boolean {",
      "    for (const stored of this.records.values()) {",
      "      if (stored === token) return true;",
      "    }",
      "    return false;",
      "  }",
      "}",
      "",
    ].join("\n"),
    "utf8",
  );

  writeFileSync(
    join(root, "src", "AuthService.ts"),
    [
      'import { TokenStore } from "./TokenStore";',
      "",
      "export class AuthService {",
      "  constructor(private readonly store: TokenStore) {}",
      "",
      "  authenticateRequest(headerToken: string): boolean {",
      "    return this.store.verifyToken(headerToken);",
      "  }",
      "}",
      "",
      "export function loginSession(store: TokenStore, token: string): boolean {",
      "  const auth = new AuthService(store);",
      "  return auth.authenticateRequest(token);",
      "}",
      "",
    ].join("\n"),
    "utf8",
  );

  writeFileSync(
    join(root, "tests", "AuthService.test.ts"),
    [
      'import { AuthService, loginSession } from "../src/AuthService";',
      'import { TokenStore } from "../src/TokenStore";',
      "",
      "export function testAuthFlow(): boolean {",
      "  const store = new TokenStore();",
      '  store.saveToken("u1", "tok-123");',
      "  const svc = new AuthService(store);",
      '  return svc.authenticateRequest("tok-123") && loginSession(store, "tok-123");',
      "}",
      "",
    ].join("\n"),
    "utf8",
  );

  writeFileSync(join(root, ".env"), "SUPER_SECRET_API_KEY=do_not_expose_12345\n", "utf8");
  return root;
}

describe("plugin-code-graph end-to-end", () => {
  test("mounts in bootHarness, discovers sibling workspace roots, defaults to explore, and excludes .env secrets", async () => {
    const repoDir = createMultiFileFixture();
    const dataDir = makeTempDir("cg-plugin-data-");

    const workspaceStub = definePlugin({
      name: "workspace-stub",
      inject: ["tools"],
      capabilities: [PluginCapability.ContributeTools],
      apply(ctx) {
        ctx.tools.register(
          "stub_fs",
          {
            description: "stub workspace provider",
            access: "read",
            workspace: () => repoDir,
            handler: () => "ok",
          },
          ctx,
        );
      },
    });

    const kernel = await bootHarness({
      builtins: {
        "workspace-stub": workspaceStub,
      },
      modules: {
        "@agent-harness/plugin-code-graph/CodeGraph": codeGraphEntry,
      },
      plugins: [
        { id: "workspace-stub", module: "cordis:workspace-stub", enabled: true },
        { id: CODE_GRAPH_PLUGIN, module: "@agent-harness/plugin-code-graph/CodeGraph", enabled: true, options: { dataDir } },
      ],
    });
    kernels.push(kernel);

    const tool = kernel.root.tools.require(CODE_GRAPH_TOOL);
    expect(tool.access).toBe("read");

    const signal = new AbortController().signal;
    const output = String(await tool.handler({ query: "loginSession verifyToken SUPER_SECRET_API_KEY" }, { signal }));

    expect(output.length).toBeLessThanOrEqual(MAX_EXPLORE_OUTPUT_CHARS);
    expect(output).toContain("state: ready");
    expect(output).toContain("src/AuthService.ts");
    expect(output).toContain("src/TokenStore.ts");
    expect(output).toMatch(/\n\d+\t.*verifyToken/);
    expect(output).toContain("spine:");
    expect(output).not.toContain("do_not_expose_12345");
    expect(output).not.toContain(".env");
  });

  test("anti-mis-slicing drift guard withholds or labels drifted files instead of slicing wrong index lines", () => {
    const longDiskBody = Array.from({ length: 120 }, (_, i) => `const shiftedLine${i + 1} = ${i + 1};`).join("\n");

    const smallDriftOut = formatExploreOutput({
      state: "ready",
      repo: "demo",
      headSha: "abc1234",
      query: "verifyToken",
      spineHops: [],
      dynamicBoundaries: [],
      files: [
        {
          candidate: {
            relPath: "src/SmallDrift.ts",
            score: 1.0,
            isSpine: true,
            skeletonOnly: false,
            totalBytes: 60,
            spans: [{ startLine: 50, endLine: 55, symbolName: "staleSpan", isSpine: true }],
          },
          allocation: {
            relPath: "src/SmallDrift.ts",
            allocatedChars: 1_500,
            shipWholeFile: false,
            skeletonOnly: false,
            pointerOnly: false,
          },
          freshness: {
            kind: FileFreshnessKind.DriftedOnDisk,
            relPath: "src/SmallDrift.ts",
            indexedSha256: "old-sha",
            diskSha256: "new-sha",
            diskText: "export function freshOnDisk(): number {\n  return 42;\n}",
            lineCount: 3,
          },
          symbols: [
            {
              checkoutId: "c1",
              nodeId: "src/SmallDrift.ts::staleSpan",
              kind: SymbolKind.Function,
              name: "staleSpan",
              nameLower: "stalespan",
              qualifiedName: "staleSpan",
              relPath: "src/SmallDrift.ts",
              language: "typescript",
              startLine: 50,
              endLine: 55,
              signature: "function staleSpan()",
              docstring: null,
              returnType: null,
              isExported: true,
            },
          ],
        },
        {
          candidate: {
            relPath: "src/LargeDrift.ts",
            score: 0.8,
            isSpine: false,
            skeletonOnly: false,
            totalBytes: longDiskBody.length,
            spans: [{ startLine: 10, endLine: 20, symbolName: "oldFn", isSpine: false }],
          },
          allocation: {
            relPath: "src/LargeDrift.ts",
            allocatedChars: 300,
            shipWholeFile: false,
            skeletonOnly: false,
            pointerOnly: false,
          },
          freshness: {
            kind: FileFreshnessKind.DriftedOnDisk,
            relPath: "src/LargeDrift.ts",
            indexedSha256: "old-large",
            diskSha256: "new-large",
            diskText: longDiskBody,
            lineCount: 120,
          },
          symbols: [],
        },
      ],
    });

    expect(smallDriftOut).toContain("STALE FILES ON DISK");
    expect(smallDriftOut).toContain("[current disk, drifted from index]");
    expect(smallDriftOut).toContain("1\texport function freshOnDisk()");
    expect(smallDriftOut).toContain("(changed on disk since index — call file_read directly on this file)");
    expect(smallDriftOut).not.toContain("10\tconst shiftedLine10");
  });

  test("impact, outline, status, recoverable repo guidance, and secret/outside-root security refusals", async () => {
    const repoDir = createMultiFileFixture();
    const dataDir = makeTempDir("cg-plugin-ops-");

    const kernel = await bootHarness({
      modules: { "@agent-harness/plugin-code-graph": codeGraphModule },
      plugins: [
        {
          id: CODE_GRAPH_PLUGIN,
          module: "@agent-harness/plugin-code-graph",
          enabled: true,
          options: { dataDir, roots: [repoDir] },
        },
      ],
    });
    kernels.push(kernel);

    const tool = kernel.root.tools.require(CODE_GRAPH_TOOL);
    const signal = new AbortController().signal;

    // 1. op: "impact"
    const impactOut = String(await tool.handler({ op: CodeGraphOp.Impact, target: "verifyToken" }, { signal }));
    expect(impactOut).toContain("epistemic:");
    expect(impactOut).toContain("tier:");
    expect(impactOut).toContain("Production callers");
    expect(impactOut).toContain("authenticateRequest");

    const authImpact = String(await tool.handler({ op: CodeGraphOp.Impact, target: "authenticateRequest" }, { signal }));
    expect(authImpact).toContain("Production callers");
    expect(authImpact).toContain("Direct tests");
    expect(authImpact).toContain("testAuthFlow");

    // 2. Unknown repo returns non-throwing guidance listing valid repo names
    const typoRepoOut = String(
      await tool.handler({ op: CodeGraphOp.Explore, query: "verifyToken", repo: "nonexistent-typo-repo" }, { signal }),
    );
    expect(typoRepoOut).toContain("state: guidance");
    expect(typoRepoOut).toContain("unknown_repo");
    expect(typoRepoOut).toContain("available_repos:");

    // 3. Security refusals fail closed by throwing
    expect(() => tool.handler({ op: CodeGraphOp.Outline, path: ".env" }, { signal })).toThrow(/secret_path refused/);
    expect(() => tool.handler({ op: CodeGraphOp.Outline, path: "../outside" }, { signal })).toThrow(/outside_root refused/);

    // 4. op: "outline" & op: "status"
    const outlineOut = String(await tool.handler({ op: CodeGraphOp.Outline, path: "src" }, { signal }));
    expect(outlineOut).toContain("src/AuthService.ts");
    expect(outlineOut).toContain("src/TokenStore.ts");
    expect(outlineOut).toContain("importers");

    const statusOut = String(
      await tool.handler({ op: CodeGraphOp.Status, check_paths: ["src/AuthService.ts"] }, { signal }),
    );
    expect(statusOut).toContain("state: ready");
    expect(statusOut).toContain("files: 3");
    expect(statusOut).toContain("Missed / unparsed files in scope: 0");
  });

  test("dogfoods actual packages/kernel checkout and returns real numbered source and graph structure", async () => {
    const kernelPkgRoot = resolve("packages/kernel");
    const dataDir = makeTempDir("cg-dogfood-kernel-");

    const kernel = await bootHarness({
      modules: { "@agent-harness/plugin-code-graph": codeGraphModule },
      plugins: [
        {
          id: CODE_GRAPH_PLUGIN,
          module: "@agent-harness/plugin-code-graph",
          enabled: true,
          options: { dataDir, roots: [kernelPkgRoot] },
        },
      ],
    });
    kernels.push(kernel);

    const tool = kernel.root.tools.require(CODE_GRAPH_TOOL);
    const signal = new AbortController().signal;

    const exploreOut = String(
      await tool.handler({ query: "bootHarness definePlugin Registry" }, { signal }),
    );

    expect(exploreOut.length).toBeLessThanOrEqual(MAX_EXPLORE_OUTPUT_CHARS);
    expect(exploreOut).toContain("state: ready");
    expect(exploreOut).toMatch(/\n\d+\t.*(?:bootHarness|definePlugin|class Registry)/);
    expect(exploreOut).toMatch(/src\/(?:Boot|Plugin|Registry)\.ts/);

    const statusOut = String(await tool.handler({ op: CodeGraphOp.Status }, { signal }));
    expect(statusOut).toContain("state: ready");
    expect(statusOut).toMatch(/nodes:\s+[1-9]\d*/);
    expect(statusOut).toMatch(/edges:\s+[1-9]\d*/);
  });
});
