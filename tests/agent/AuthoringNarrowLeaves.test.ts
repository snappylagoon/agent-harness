import { expect, test } from "bun:test";
import { resolve } from "node:path";

import * as Local from "@agent-harness/agent/tools/Local";
import * as Errors from "@agent-harness/agent/tools/Errors";
import * as Listing from "@agent-harness/agent/skills/Listing";
import * as SkillsTool from "@agent-harness/agent/SkillsTool";
import { sdkBuildInputProblems } from "../../scripts/PluginSdkIsolation";

test("Local keeps the shared tool error identity", () => {
  expect(Local.AiToolFailure).toBe(Errors.AiToolFailure);
  expect(Local.validationMessage).toBe(Errors.validationMessage);
});

test("SkillsTool keeps the identity of every pure listing helper", () => {
  const names = ["SKILL_MISSING", "SKILL_UNLOADABLE", "skillExpanded", "skillsByName", "onDemand", "skillHidden", "visibleSkills", "SKILL_LISTING_LIMITS", "skillSummary", "availableSkills"] as const;
  const reexported = SkillsTool as unknown as Record<string, unknown>;
  const listing = Listing as unknown as Record<string, unknown>;
  for (const name of names) {
    expect(reexported[name]).toBe(listing[name]);
  }
});

test("authoring helper leaves bundle without the host tool runtime", async () => {
  const root = resolve(import.meta.dir, "../..");
  const inputs: string[] = [];
  const result = await Bun.build({
    entrypoints: ["tools/Ask.ts", "tools/FilePaths.ts", "tools/Errors.ts", "skills/Listing.ts", "records/Context.ts", "hooks/events/UserPromptExpansion.ts"]
      .map((leaf) => resolve(root, "packages/agent/src", leaf)),
    target: "bun",
    plugins: [{ name: "sdk-helper-inputs", setup(build) {
      build.onLoad({ filter: /./ }, (args) => { inputs.push(args.path); return undefined; });
    } }],
  });
  expect(result.success, result.logs.map((log) => log.message).join("\n")).toBe(true);
  expect(inputs.filter((path) => path.replaceAll("\\", "/").endsWith("packages/agent/src/tools/Local.ts"))).toEqual([]);
  expect(sdkBuildInputProblems(inputs)).toEqual([]);
});
