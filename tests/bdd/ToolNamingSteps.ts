import { expect } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { bootHarness } from "@agent-harness/kernel";
import { askUserQuestionSpec } from "@agent-harness/agent/tools/Ask";
import { aiToolListEverything } from "@agent-harness/agent/tools/Contract";
import type { IAiToolRuntime } from "@agent-harness/agent/tools/Contract";
import { BuiltinTool, DEFAULT_BUILTIN_TOOLS } from "@agent-harness/agent";
import { builtinTools } from "@agent-harness/agent/tools/Builtin";
import { skillLookupRuntime } from "@agent-harness/agent/SkillResources";
import { skillsRuntime } from "@agent-harness/agent/SkillsTool";
import { searchModesOf } from "@agent-harness/sessions/search/Modes";
import { searchToolSpecs } from "@agent-harness/sessions/SearchTools";
import { FILES } from "../support/FileTools";
import { steps } from "./Steps";
import type { World } from "./World";

// The naming rule (AGENTS.md): tool names, tool arguments and wire enum values are snake_case. Checked over the input schema of
// every tool the default registries and builtins register, and the four search tools in both embedding modes.

const SNAKE = /^[a-z][a-z0-9]*(_[a-z0-9]+)*$/;

/** Names that break the rule and cannot be renamed, with why. None today. */
const ALLOWED: ReadonlySet<string> = new Set<string>([]);

const PLUGINS = join(import.meta.dir, "..", "..", "packages").replaceAll("\\", "/");

type Found = { readonly tool: string; readonly schema: Record<string, unknown> };

/** Every property name, required name and string enum or const value in a JSON schema, as `where: value`. */
function spellings(schema: unknown, path: string, found: string[] = []): string[] {
  if (Array.isArray(schema)) {
    schema.forEach((one, index) => spellings(one, `${path}[${index}]`, found));
    return found;
  }
  if (typeof schema !== "object" || schema === null) {
    return found;
  }
  for (const [key, value] of Object.entries(schema as Record<string, unknown>)) {
    if (key === "description" || key === "default" || key === "title" || key === "examples" || key === "pattern") {
      continue;
    }
    if (key === "properties" && typeof value === "object" && value !== null) {
      for (const [name, inner] of Object.entries(value as Record<string, unknown>)) {
        found.push(`${path}.${name}\u0000${name}`);
        spellings(inner, `${path}.${name}`, found);
      }
    } else if (key === "required" && Array.isArray(value)) {
      value.forEach((name) => found.push(`${path}.required\u0000${String(name)}`));
    } else if ((key === "enum" || key === "const") && value !== null) {
      for (const one of Array.isArray(value) ? value : [value]) {
        if (typeof one === "string") {
          found.push(`${path} (${key})\u0000${one}`);
        }
      }
    } else {
      spellings(value, path, found);
    }
  }
  return found;
}

async function specsOf(runtime: IAiToolRuntime): Promise<Found[]> {
  return (await runtime.tools(aiToolListEverything())).map((spec) => ({ tool: spec.tool.name, schema: spec.tool.inputSchema as Record<string, unknown> }));
}

steps.step("every tool the registries and builtins register, and the search tools in both embedding modes, is spelled in snake_case", async (world: World) => {
  const found: Found[] = [];

  // the tools plugins as the shipped config mounts them, read back from the tools registry
  const root = mkdtempSync(join(tmpdir(), "tool-names-"));
  world.cleanups.push(() => rmSync(root, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }));
  const kernel = await bootHarness({ plugins: [] });
  world.asyncCleanups.push(async () => await kernel.dispose());
  await kernel.mount({ id: "builtin", module: `${PLUGINS}/plugin-tools/src/Builtin.ts`, options: { root, tools: [BuiltinTool.CurrentTime, ...DEFAULT_BUILTIN_TOOLS, ...FILES] } } as never);
  await kernel.mount({ id: "embedding", module: `${PLUGINS}/plugin-seams/src/Embedding.ts`, options: { model: "fake:embed" } } as never);
  await kernel.mount({ id: "memory", module: `${PLUGINS}/plugin-tools/src/Memory.ts`, options: { tenant: "acme" } } as never);
  const registered = kernel.root.tools.ids();
  for (const id of registered) {
    found.push({ tool: id, schema: (kernel.root.tools.require(id).inputSchema ?? {}) as Record<string, unknown> });
  }
  // it did register the tools it is meant to guard
  expect(registered).toEqual(expect.arrayContaining(["current_time", "read_file", "memory_search", "memory_read", "session_search", "session_read"]));

  // what the agent package registers by itself, and the search tools as each embedding mode shows them
  found.push(...(await specsOf(builtinTools(root, { tools: [BuiltinTool.CurrentTime, ...DEFAULT_BUILTIN_TOOLS, ...FILES] }))));
  found.push(...(await specsOf(skillsRuntime([]))));
  found.push(...(await specsOf(skillLookupRuntime([]))));
  const ask = askUserQuestionSpec();
  found.push({ tool: ask.tool.name, schema: ask.tool.inputSchema as Record<string, unknown> });
  for (const embedding of [null, { model: "fake:embed" }]) {
    for (const spec of Object.values(searchToolSpecs(searchModesOf(embedding)))) {
      found.push({ tool: spec.tool.name, schema: spec.tool.inputSchema as Record<string, unknown> });
    }
  }

  const offenders: string[] = [];
  for (const { tool, schema } of found) {
    if (!SNAKE.test(tool) && !ALLOWED.has(tool)) {
      offenders.push(`tool name: ${tool}`);
    }
    for (const item of spellings(schema, tool)) {
      const [where, name] = item.split("\u0000") as [string, string];
      if (!SNAKE.test(name) && !ALLOWED.has(`${tool}:${name}`)) {
        offenders.push(`${where}: ${name}`);
      }
    }
  }
  expect([...new Set(offenders)]).toEqual([]);
  expect(found.length).toBeGreaterThan(15);
});
