import { describe, expect, test } from "bun:test";
import { readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";

import { packageDir } from "./Imports";
import { ROOT } from "./SourceScan";


const SKILLS_CONFIG = join(ROOT, "config/skills");
const SKILLS_PACKAGE = join(packageDir("plugin-skills"), "src", "internal");
const AGENTS_CONFIG = join(ROOT, "config/agents");
const AGENTS_PACKAGE = join(ROOT, "packages/plugin-agents/src");

const isShippedSkill = (name: string): boolean => name === "agha" || name.startsWith("agha-") || name === "browser-requests" || name === "computer-use";

function filesUnder(root: string, prefix = ""): string[] {
  const found: string[] = [];
  for (const entry of readdirSync(join(root, prefix), { withFileTypes: true })) {
    const rel = prefix === "" ? entry.name : `${prefix}/${entry.name}`;
    if (entry.isDirectory()) {
      found.push(...filesUnder(root, rel));
    } else {
      found.push(rel);
    }
  }
  return found.sort();
}

/** Config originals keep logical .tsx names; the package stores those template sources as .tsx.txt. */
export function packageSkillAsset(configRelative: string): string {
  return configRelative.endsWith(".tsx") ? `${configRelative}.txt` : configRelative;
}

const drifted = (configRoot: string, packageRoot: string, assets: readonly string[], packagePath: (rel: string) => string): string[] =>
  assets.filter((rel) => readFileSync(join(configRoot, rel), "utf8") !== readFileSync(join(packageRoot, packagePath(rel)), "utf8"));

describe("a shipped asset has one definition", () => {
  test.each([
    ["a markdown file", "agha/SKILL.md", "agha/SKILL.md"],
    ["a json template", "agha-ui-plugin/templates/ui.plugin.json", "agha-ui-plugin/templates/ui.plugin.json"],
    ["a tsx template source", "agha-ui-plugin/templates/composer/src/index.tsx", "agha-ui-plugin/templates/composer/src/index.tsx.txt"],
  ] as const)("packageSkillAsset maps %s", (_label, configRelative, packageRelative) => {
    expect(packageSkillAsset(configRelative)).toBe(packageRelative);
  });

  test("the package-local Skills assets match config/skills", () => {
    const configFolders = readdirSync(SKILLS_CONFIG, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && isShippedSkill(entry.name))
      .map((entry) => entry.name)
      .sort();
    const packageFolders = readdirSync(SKILLS_PACKAGE, { withFileTypes: true })
      .filter((entry) => entry.isDirectory())
      .map((entry) => entry.name)
      .sort();
    expect(packageFolders).toEqual(configFolders);

    const configAssets = configFolders.flatMap((folder) => filesUnder(join(SKILLS_CONFIG, folder)).map((rel) => `${folder}/${rel}`)).sort();
    const packageAssets = filesUnder(SKILLS_PACKAGE).filter((rel) => rel !== "Texts.ts").sort();
    expect(packageAssets).toEqual(configAssets.map(packageSkillAsset).sort());
    expect(drifted(SKILLS_CONFIG, SKILLS_PACKAGE, configAssets, packageSkillAsset)).toEqual([]);
  });

  test("the package-local Agents assets match config/agents", () => {
    const configAssets = filesUnder(AGENTS_CONFIG).filter((rel) => rel.endsWith(".agent.yaml")).sort();
    const packageAssets = filesUnder(AGENTS_PACKAGE).filter((rel) => rel.endsWith(".agent.yaml")).sort();
    expect(packageAssets).toEqual(configAssets);
    expect(drifted(AGENTS_CONFIG, AGENTS_PACKAGE, configAssets, (rel) => rel)).toEqual([]);
  });
});
