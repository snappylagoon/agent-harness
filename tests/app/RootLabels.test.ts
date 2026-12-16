import { describe, expect, test } from "bun:test";

import { emptyRootsText, rootLabel } from "@agent-harness/app/features/files/RootLabels";

describe("explorer root labels", () => {
  test.each([
    ["project root", { name: "proj", kind: "project" as const }, "Project root"],
    ["repo of the project", { name: "api", kind: "repo" as const }, "api"],
    ["task folder worktree with a branch", { name: "api", kind: "repo" as const, branch: "feat/x" }, "api (feat/x)"],
    ["worktree whose branch cannot be read", { name: "api", kind: "repo" as const, branch: null }, "api"],
  ])("%s", (_name, root, label) => {
    expect(rootLabel(root)).toBe(label);
  });

  test.each([
    ["no task folder", undefined, "This project has no folder to show."],
    ["task folder present", { name: "t1", missing: false }, "This project has no folder to show."],
    ["task folder missing", { name: "t1", missing: true }, "The task folder t1 is missing."],
  ])("empty text: %s", (_name, folder, text) => {
    expect(emptyRootsText(folder)).toBe(text);
  });
});
