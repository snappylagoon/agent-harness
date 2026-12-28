import { realpathSync, statSync } from "node:fs";
import { basename, parse as parsePath, resolve } from "node:path";

import { definePlugin, PluginCapability, type Context, type IPlugin } from "@agent-harness/plugin-sdk";

import { CodeGraphService, type RepoTarget } from "./CodeGraphService";
import { CODE_GRAPH_PLUGIN, CODE_GRAPH_TOOL } from "./Names";
import { codeGraphToolEntry } from "./Tool";

export interface ICodeGraphOptions {
  readonly dataDir?: string;
  readonly prefix?: string;
  readonly roots?: readonly string[] | (() => readonly string[]);
}

function isRootDirectory(absPath: string): boolean {
  const parsed = parsePath(absPath);
  return absPath.replace(/[\\/]+$/, "").toLowerCase() === parsed.root.replace(/[\\/]+$/, "").toLowerCase();
}

function collectTargets(
  ctx: Context,
  ownToolId: string,
  options: ICodeGraphOptions | undefined,
  conversationId: string | null,
): readonly RepoTarget[] {
  const rawPaths: string[] = [];

  if (options?.roots !== undefined) {
    const provided = typeof options.roots === "function" ? options.roots() : options.roots;
    for (const p of provided) {
      if (typeof p === "string" && p.trim().length > 0) {
        rawPaths.push(p);
      }
    }
  }

  for (const row of ctx.tools.list()) {
    if (row.id === ownToolId) continue;
    try {
      const ws = row.entry.workspace?.({ conversationId });
      if (typeof ws === "string" && ws.trim().length > 0) {
        rawPaths.push(ws);
      }
    } catch {
      // ignore sibling workspace lookup failure
    }
    try {
      const folders = row.entry.folders?.({ conversationId });
      if (Array.isArray(folders)) {
        for (const f of folders) {
          if (typeof f?.path === "string" && f.path.trim().length > 0) {
            rawPaths.push(f.path);
          }
        }
      }
    } catch {
      // ignore sibling folders lookup failure
    }
  }

  const seen = new Set<string>();
  const usedNames = new Set<string>();
  const targets: RepoTarget[] = [];

  for (const candidate of rawPaths) {
    let real: string;
    try {
      real = realpathSync(resolve(candidate));
      if (!statSync(real).isDirectory() || isRootDirectory(real)) continue;
    } catch {
      continue;
    }

    const key = process.platform === "win32" ? real.replaceAll("\\", "/").toLowerCase() : real.replaceAll("\\", "/");
    if (seen.has(key)) continue;
    seen.add(key);

    let name = basename(real) || "repo";
    if (usedNames.has(name.toLowerCase())) {
      name = `${name}-${targets.length + 1}`;
    }
    usedNames.add(name.toLowerCase());
    targets.push({ name, rootPath: real });
  }

  return targets;
}

export const codeGraph: IPlugin<ICodeGraphOptions | undefined> = definePlugin<ICodeGraphOptions | undefined>({
  name: CODE_GRAPH_PLUGIN,
  inject: ["tools"],
  capabilities: [PluginCapability.ContributeTools],
  apply(ctx: Context, options: ICodeGraphOptions | undefined): void {
    const service = new CodeGraphService(options?.dataDir);
    const toolId = `${options?.prefix ?? ""}${CODE_GRAPH_TOOL}`;

    ctx.tools.register(
      toolId,
      codeGraphToolEntry(service, (conversationId) => collectTargets(ctx, toolId, options, conversationId)),
      ctx,
    );

    ctx.effect(() => () => {
      service.dispose();
    });
  },
});

export default codeGraph;
