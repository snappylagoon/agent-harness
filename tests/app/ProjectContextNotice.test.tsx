import { afterEach, describe, expect, test } from "bun:test";

import { cleanup, render, within } from "./Dom";

import { ProjectContextCard, hasProjectContext } from "@agent-harness/app/features/chat/ProjectContextNotice";
import { formatProjectContext } from "../../apps/agent-harness-cli/src/commands/Sessions";

afterEach(cleanup);

describe("ProjectContextNotice", () => {
  test("renders nothing when contextFiles and skills are both empty", () => {
    expect(hasProjectContext(undefined)).toBe(false);
    expect(hasProjectContext({ contextFiles: [], skills: [] })).toBe(false);
    const { container } = render(<ProjectContextCard summary={{ contextFiles: [], skills: [] }} />);
    expect(container.querySelector("[data-slot=project-context-notice]")).toBeNull();
  });

  test("renders Project Context with [Context] files and [Skills] list in Agha style", () => {
    const summary = {
      contextFiles: ["AGENTS.md", "CLAUDE.md"],
      skills: ["find-skills", "orca-cli", "orchestration", "wait-what"],
    };
    const view = render(<ProjectContextCard summary={summary} />);
    const card = view.getByRole("status", { name: "Project Context" });
    expect(card.getAttribute("data-slot")).toBe("project-context-notice");
    expect(within(card).getByText("Project Context")).toBeTruthy();
    expect(within(card).getByText("[Context]")).toBeTruthy();
    expect(within(card).getByText("AGENTS.md")).toBeTruthy();
    expect(within(card).getByText("CLAUDE.md")).toBeTruthy();
    expect(within(card).getByText("[Skills]")).toBeTruthy();
    expect(within(card).getByText("find-skills, orca-cli, orchestration, wait-what")).toBeTruthy();
  });

  test("CLI formatProjectContext formats context files and skills cleanly", () => {
    expect(formatProjectContext(undefined)).toBeNull();
    expect(formatProjectContext({ contextFiles: [], skills: [] })).toBeNull();
    expect(
      formatProjectContext({
        contextFiles: ["AGENTS.md"],
        skills: ["find-skills", "orca-cli", "orchestration", "wait-what"],
      }),
    ).toBe(
      [
        "Project Context:",
        "",
        "[Context]\n  AGENTS.md",
        "",
        "[Skills]\n  find-skills, orca-cli, orchestration, wait-what",
      ].join("\n"),
    );
  });
});
