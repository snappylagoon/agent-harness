import { expect, test } from "bun:test";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { ROOT } from "./SourceScan";

// A SKILL.md that names a `references/` or `templates/` file must ship it: a name with no file is a dead pointer the model cannot follow.

const SKILLS = join(ROOT, "config/skills");
const NAMED = /\b(?:references|templates)\/[\w./-]*\w\.\w+/g;

test("every references/ or templates/ file a SKILL.md names exists in its folder", () => {
  const missing: string[] = [];
  for (const file of new Bun.Glob("*/SKILL.md").scanSync({ cwd: SKILLS })) {
    const folder = file.replaceAll("\\", "/").split("/")[0] as string;
    for (const path of new Set(readFileSync(join(SKILLS, file), "utf8").match(NAMED) ?? [])) {
      if (!existsSync(join(SKILLS, folder, path))) {
        missing.push(`${folder}/SKILL.md names ${path}`);
      }
    }
  }
  expect(missing).toEqual([]);
});
