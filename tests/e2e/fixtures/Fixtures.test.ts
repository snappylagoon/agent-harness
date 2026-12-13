import { describe, expect, test } from "bun:test";

import { validateFiles } from "@agent-harness/plugin-ui/Store";

import { BROKEN_PROBLEM_FRAGMENT, BROKEN_SLOT, FUTURE_ENGINES_RANGE, PluginId } from "./Names";
import { MANIFEST_FILE, brokenPlugin, incompatiblePlugin, navPluginV1, navPluginV2 } from "./Plugins";
import type { PluginFiles } from "./Plugins";

// The fixtures of the loop spec, checked by the host's own validator (in memory): the good ones pass, the broken one is refused with the sentence the spec waits for,
// the future one is refused as incompatible.

const host = { hostContract: 5, hostVersion: "0.1.0" };
const check = (id: string, files: PluginFiles) => validateFiles({ ...files }, { ...host, folderName: id });

describe("the loop fixtures", () => {
  test.each([
    ["nav v1", navPluginV1],
    ["nav v2", navPluginV2],
  ])("%s passes the manifest validator", (_name, files) => {
    const result = check(PluginId.nav, files);
    expect({ problems: result.problems, unmet: result.unmet }).toEqual({ problems: [], unmet: null });
  });

  test("the broken manifest is refused with the sentence the spec waits for", () => {
    const result = check(PluginId.nav, brokenPlugin);
    expect(result.ok).toBe(false);
    expect(result.problems.join("\n")).toContain(BROKEN_PROBLEM_FRAGMENT);
    expect(brokenPlugin[MANIFEST_FILE]).toContain(BROKEN_SLOT);
  });

  test("the future plugin is refused as incompatible, naming the range and the running version", () => {
    const result = check(PluginId.incompatible, incompatiblePlugin);
    expect(result.problems).toEqual([]);
    expect(result.unmet?.engines).toEqual({ need: FUTURE_ENGINES_RANGE, have: host.hostVersion });
  });
});
