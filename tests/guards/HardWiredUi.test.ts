import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { ratchetProblems } from "./Ratchet";
import { ROOT } from "./SourceScan";


const APP = `apps/${HARNESS_NAME}-app/src`;

const files = [...new Bun.Glob(`${APP}/**/*.{ts,tsx}`).scanSync({ cwd: ROOT })]
  .map((path) => path.replaceAll("\\", "/"))
  .filter((path) => !path.includes("/components/ui/"))
  .sort()
  .map((path) => ({ path, code: readFileSync(join(ROOT, path), "utf8").replace(/^[ \t]*\/\/.*$/gm, "") }));

const RULES: readonly (readonly [rule: string, pattern: RegExp, homes: readonly string[]])[] = [
  ["hardWiredSettingsTab", /\bshown === "/g, []],
  ["hardWiredRouteArray", /:\s*readonly RouteDef\[\]\s*=\s*\[/g, ["src/routes.tsx", "router/Routes.ts"]],
  ["hardWiredHeaderButton", /<Button\b[^>\n]*aria-label="(?:Session settings|New session)"/g, ["screens/chat/HeaderActions.tsx"]],
];

describe("the app's hard-wired UI", () => {
  test.each(RULES)("%s", (rule, pattern, homes) => {
    const found: Record<string, number> = {};
    for (const file of files) {
      if (homes.some((home) => file.path.endsWith(home))) {
        continue;
      }
      const count = [...file.code.matchAll(pattern)].length;
      if (count > 0) {
        found[file.path] = count;
      }
    }
    expect(ratchetProblems(rule, found)).toEqual([]);
  });
});
