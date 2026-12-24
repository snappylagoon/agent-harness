import { isAbsolute, posix, relative, resolve } from "node:path";

import { holdsSecrets } from "@agent-harness/agent";
import type { IToolCall, IToolEntry } from "@agent-harness/kernel";

import type { CodeGraphService, RepoTarget } from "./CodeGraphService";
import { formatGuidanceOutput } from "./Formatter";
import { CODE_GRAPH_OPS, CodeGraphOp, DiffScope } from "./Names";

export const CODE_GRAPH_TOOL_DESCRIPTION =
  "Navigate the repository symbol & call graph in one read-only call. " +
  'Default `op: "explore"` ranks symbols via Random Walk with Restart, traces call spines, and returns exact `<line>\\t<code>` source clusters under a strict token budget. ' +
  'Use `op: "impact"` before refactoring to verify production/test blast radius with rg residual certainty; `op: "outline"` for directory signatures; `op: "status"` for index health.';

export const CODE_GRAPH_INPUT_SCHEMA: Readonly<Record<string, unknown>> = {
  type: "object",
  properties: {
    op: {
      type: "string",
      enum: [...CODE_GRAPH_OPS],
      description: 'Operation: "explore" (default), "impact", "outline", or "status".',
    },
    query: {
      type: "string",
      description: 'For "explore": symbol names, concepts, `file.ts:start-end`, or `path.ts::Symbol`.',
    },
    target: {
      type: "string",
      description: 'For "impact": symbol name, `path/file.ts::Symbol`, or file path.',
    },
    diff_scope: {
      type: "string",
      enum: [DiffScope.Unstaged, DiffScope.Staged, DiffScope.Head],
      description: 'For "impact" when `target` is omitted: analyze symbols touched by git diff.',
    },
    path: {
      type: "string",
      description: 'For "outline": relative directory or file prefix inside the target repository.',
    },
    repo: {
      type: "string",
      description: "Optional repository name or folder basename when multiple roots are mounted.",
    },
    max_files: {
      type: "integer",
      minimum: 1,
      maximum: 15,
      description: 'For "explore": maximum active files with inline source slices.',
    },
    depth: {
      type: "integer",
      minimum: 1,
      maximum: 4,
      description: 'For "impact" or "outline": traversal / directory depth.',
    },
    include_tests: {
      type: "boolean",
      description: 'For "explore": include test files in top active slices.',
    },
    include_heuristic: {
      type: "boolean",
      description: 'For "impact": include heuristic edges beyond hop 1.',
    },
    check_paths: {
      type: "array",
      items: { type: "string" },
      description: 'For "status": specific relative paths to check for missed/parse warnings.',
    },
  },
  additionalProperties: false,
};

function assertSafeRelPath(rawPath: string, rootPath?: string): void {
  const trimmed = rawPath.trim();
  if (!trimmed) return;
  const slash = trimmed.replaceAll("\\", "/");
  const normalized = posix.normalize(slash);

  if (
    normalized === ".." ||
    normalized.startsWith("../") ||
    slash.split("/").includes("..") ||
    (!rootPath && isAbsolute(trimmed))
  ) {
    throw new Error(`outside_root refused: "${rawPath}"`);
  }

  let checkRel = normalized.replace(/^\.\//, "");
  if (rootPath) {
    const absCandidate = isAbsolute(trimmed) ? resolve(trimmed) : resolve(rootPath, trimmed);
    const rel = relative(resolve(rootPath), absCandidate).replaceAll("\\", "/");
    if (rel === ".." || rel.startsWith("../") || isAbsolute(rel)) {
      throw new Error(`outside_root refused: "${rawPath}"`);
    }
    checkRel = rel || ".";
  }

  if (holdsSecrets(checkRel) || holdsSecrets(slash)) {
    throw new Error(`secret_path refused: "${rawPath}"`);
  }
}

function extractPathPortionFromTarget(rawTarget: string): string | null {
  if (rawTarget.includes("::")) {
    return rawTarget.split("::")[0] ?? null;
  }
  if (rawTarget.includes("/") || rawTarget.includes("\\") || rawTarget.startsWith(".")) {
    return rawTarget;
  }
  return null;
}

export function codeGraphToolEntry(
  service: CodeGraphService,
  resolveTargets: (conversationId: string | null) => readonly RepoTarget[],
): IToolEntry {
  return {
    description: CODE_GRAPH_TOOL_DESCRIPTION,
    access: "read",
    inputSchema: CODE_GRAPH_INPUT_SCHEMA,
    handler(input: Record<string, unknown>, call: IToolCall): Promise<string> {
      const conversationId =
        (call.extras as { readonly conversationId?: string | null } | undefined)?.conversationId ?? null;
      const targets = resolveTargets(conversationId);

      const rawOp = typeof input.op === "string" ? input.op.trim().toLowerCase() : CodeGraphOp.Explore;
      const repo = typeof input.repo === "string" ? input.repo : undefined;
      const resolvedRepo = service.resolveTargetRepo(targets, repo, rawOp as CodeGraphOp);
      const targetRoot = resolvedRepo.ok ? resolvedRepo.target.rootPath : undefined;

      if (typeof input.path === "string") {
        assertSafeRelPath(input.path, targetRoot);
      }
      if (typeof input.target === "string") {
        const targetPath = extractPathPortionFromTarget(input.target);
        if (targetPath) assertSafeRelPath(targetPath, targetRoot);
      }
      if (Array.isArray(input.check_paths)) {
        for (const item of input.check_paths) {
          if (typeof item === "string") assertSafeRelPath(item, targetRoot);
        }
      }

      switch (rawOp) {
        case CodeGraphOp.Explore:
          return service.explore(targets, {
            query: typeof input.query === "string" ? input.query : undefined,
            repo,
            maxFiles: typeof input.max_files === "number" ? Math.trunc(input.max_files) : undefined,
            includeTests: typeof input.include_tests === "boolean" ? input.include_tests : undefined,
          });

        case CodeGraphOp.Impact: {
          const rawScope = typeof input.diff_scope === "string" ? input.diff_scope : undefined;
          const diffScope =
            rawScope === DiffScope.Staged || rawScope === DiffScope.Head || rawScope === DiffScope.Unstaged
              ? rawScope
              : undefined;
          return service.impact(targets, {
            target: typeof input.target === "string" ? input.target : undefined,
            diffScope,
            repo,
            depth: typeof input.depth === "number" ? Math.trunc(input.depth) : undefined,
            includeHeuristic: typeof input.include_heuristic === "boolean" ? input.include_heuristic : undefined,
          });
        }

        case CodeGraphOp.Outline:
          return service.outline(targets, {
            path: typeof input.path === "string" ? input.path : undefined,
            repo,
            maxDepth: typeof input.depth === "number" ? Math.trunc(input.depth) : undefined,
          });

        case CodeGraphOp.Status: {
          const checkPaths = Array.isArray(input.check_paths)
            ? input.check_paths.filter((p): p is string => typeof p === "string")
            : undefined;
          return service.status(targets, { repo, checkPaths });
        }

        default:
          return Promise.resolve(formatGuidanceOutput({
            op: rawOp,
            reason: "invalid_op",
            message: `Unknown op "${rawOp}". Valid operations: ${CODE_GRAPH_OPS.join(", ")}.`,
          }));
      }
    },
  };
}
