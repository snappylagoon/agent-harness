import { expect, test } from "bun:test";

import { NAME_RULE_MESSAGES, createParams, initialCreateForm, validateWorkspaceName } from "@agent-harness/app/features/workspaces/CreateWorkspaceForm";
import type { CreateWorkspaceParams } from "@agent-harness/app/features/workspaces/CreateWorkspaceForm";

const names: [string, string, string | null][] = [
  ["a plain name", "other", null],
  ["empty", "  ", NAME_RULE_MESSAGES.empty],
  ["edge space", " a", NAME_RULE_MESSAGES.edgeSpace],
  ["a separator", "a/b", NAME_RULE_MESSAGES.forbidden],
  ["a colon", "a:b", NAME_RULE_MESSAGES.forbidden],
  ["double dot", "a..b", NAME_RULE_MESSAGES.dots],
  ["leading dot", ".a", NAME_RULE_MESSAGES.dots],
  ["trailing dot", "a.", NAME_RULE_MESSAGES.dots],
  ["a device name", "con", NAME_RULE_MESSAGES.device],
  ["a device name with extension", "NUL.txt", NAME_RULE_MESSAGES.device],
  ["taken, other case", "Fix-Login", "A workspace with this name exists"],
];

test.each(names)("name: %s", (_label, name, expected) => {
  expect(validateWorkspaceName(name, ["fix-login"])).toBe(expected);
});

test("name: the path limit counts the project folder", () => {
  expect(validateWorkspaceName("a".repeat(20), [], 225)).toBe(NAME_RULE_MESSAGES.tooLong);
  expect(validateWorkspaceName("a".repeat(15), [], 225)).toBeNull();
});

const all = ["api", "web"];
const base = { ...initialCreateForm(all), name: "t" };

const params: [string, Parameters<typeof createParams>[0], CreateWorkspaceParams][] = [
  ["defaults send only the name", base, { projectId: "p", name: "t" }],
  ["a subset of repos", { ...base, repos: ["api"] }, { projectId: "p", name: "t", repos: ["api"] }],
  ["base and setup are trimmed", { ...base, base: " main ", setup: " bun i " }, { projectId: "p", name: "t", base: "main", setup: "bun i" }],
  ["folders off", { ...base, includeFolders: false }, { projectId: "p", name: "t", includeFolders: false }],
  ["shared directories drop blanks", { ...base, sharedDirectories: ["node_modules", " "] }, { projectId: "p", name: "t", sharedDirectories: ["node_modules"] }],
];

test.each(params)("createParams: %s", (_label, form, expected) => {
  expect(createParams(form, "p", all)).toEqual(expected);
});
