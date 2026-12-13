import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { ratchetProblems } from "./Ratchet";
import { ROOT } from "./SourceScan";

// The app's UI is a set of registries (docs/APP.md, "Slots"): the settings tabs, the routes, the chat header's buttons and the actions under a message are
// entries that a plugin's entries sort with. A new hard-wired one beside them would be a place a plugin cannot reach, so each rule scans the app's sources
// (.ts and .tsx) for the hard-wired shape outside the file that registers the built-ins. The exceptions are recorded in `ratchet-exceptions.json` and may
// only shrink, like the other guards of this folder.

const APP = `apps/${HARNESS_NAME}-app/src`;

const files = [...new Bun.Glob(`${APP}/**/*.{ts,tsx}`).scanSync({ cwd: ROOT })]
  .map((path) => path.replaceAll("\\", "/"))
  .filter((path) => !path.includes("/components/ui/"))
  .sort()
  .map((path) => ({ path, code: readFileSync(join(ROOT, path), "utf8").replace(/^[ \t]*\/\/.*$/gm, "") }));

const RULES: readonly (readonly [rule: string, pattern: RegExp, homes: readonly string[]])[] = [
  // a settings tab is a row of `SETTINGS_TABS` with a render in `SettingsTabs.tsx`, not a `shown === "<id>"` branch of the page
  ["hardWiredSettingsTab", /\bshown === "/g, []],
  // the routes are the table of `routes.tsx` (and the registry made from it); a plugin's `/x/<owner>/<id>` is added to the registry
  ["hardWiredRouteArray", /:\s*readonly RouteDef\[\]\s*=\s*\[/g, ["src/routes.tsx", "router/Routes.ts"]],
  // the chat header's buttons are entries of `chat.header.actions` registered in `HeaderActions.tsx`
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
