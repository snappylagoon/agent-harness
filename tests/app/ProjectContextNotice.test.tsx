import { afterEach, describe, expect, test } from "bun:test";

import { cleanup, fireEvent, render, within } from "./Dom";

import { ProjectContextCard, hasProjectContext } from "@agent-harness/app/features/chat/ProjectContextNotice";
import { formatProjectContext } from "../../apps/agent-harness-cli/src/commands/Sessions";

afterEach(cleanup);

describe("ProjectContextNotice", () => {
  test("renders nothing when contextFiles and skills are both empty", () => {
    expect(hasProjectContext(undefined)).toBe(false);
    expect(hasProjectContext({ contextFiles: [], skills: [] })).toBe(false);
    const { container } = render(<ProjectContextCard summary={{ contextFiles: [], skills: [] }} onOpen={() => {}} />);
    expect(container.querySelector("[data-slot=project-context-notice]")).toBeNull();
  });

  test("each context file and skill is a link that names what to open", () => {
    const opened: unknown[] = [];
    const view = render(<ProjectContextCard summary={{ contextFiles: ["AGENTS.md"], skills: ["orca-cli"] }} onOpen={(ref) => opened.push(ref)} />);
    const card = view.getByRole("region", { name: "Project context" });
    fireEvent.click(within(card).getByRole("button", { name: "AGENTS.md" }));
    fireEvent.click(within(card).getByRole("button", { name: "orca-cli" }));
    expect(opened).toEqual([{ kind: "context_file", name: "AGENTS.md" }, { kind: "skill", name: "orca-cli" }]);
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
