import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { REVIEW_TOOL_DESCRIPTION, ReviewDepth, reviewerInstructions } from "@agent-harness/plugin-code-review";
import type { ShellSpec } from "@agent-harness/agent/tools/Shell";
import { DELEGATE_REVIEW_ATTRIBUTE } from "@agent-harness/agent";
import { ISSUE_READ_DESCRIPTION, ISSUE_REVIEW_DESCRIPTION } from "@agent-harness/sessions";
import { bashDescription } from "@agent-harness/agent/tools/Bash";
import { environmentNote } from "@agent-harness/host/EnvironmentNote";
import { GIT_NOTE_HEADER, renderGitNote } from "@agent-harness/host/GitNote";
import { NoteName } from "@agent-harness/host/NoteName";
import type { SessionNoteContext } from "@agent-harness/host/Notes";
import { userNote } from "@agent-harness/host/UserNote";
import { permissionWordingTexts } from "../support/PermissionWording";
import { automationCatalogueDescriptions } from "../../packages/host/src/automation/CatalogueTools";
import { browserToolDescriptions } from "../../packages/host/src/browser/Tools";

// The evidence gate (docs/specs/FREEHAND_ADOPTION_PLAN.md, F0): a text the model reads (the system prompt, a tool description, a note, the meter line)
// changes only with a benchmark report. `evidence-gate.json` has one row per guarded text: its sha256 and the report in docs/specs/reports/.
// Rows are only added: a hash changes together with a report path that exists, and a row is never deleted.

type Row = { readonly id: string; readonly kind: string; readonly sha256: string; readonly report: string };

const root = join(import.meta.dir, "..", "..");
const rows: Row[] = JSON.parse(readFileSync(join(import.meta.dir, "evidence-gate.json"), "utf8"));
/** The ratchet: the rows recorded so far. Raise it when a row is added; a lower count means a row was deleted. */
const MIN_ROWS = 27;

const sha256 = (text: string) => createHash("sha256").update(text).digest("hex");
const fileText = (path: string): string | null => {
  const full = join(root, path);
  return existsSync(full) ? readFileSync(full, "utf8").replace(/\r\n/g, "\n") : null;
};

const shell: ShellSpec = { kind: "bash", executable: "bash", os: "Linux" };
const repo = {
  root: "/work/app",
  name: "app",
  branch: "main",
  head: "0123456789abcdef",
  defaultBranch: "main",
  userName: "Ada",
  changes: [" M src/a.ts", "?? b.ts"],
  commits: [{ sha: "0123456789abcdef", subject: "first" }],
  viaMarker: false,
};
const system = { platform: "linux", arch: "x64", osVersion: "6.1", shell: "bash", timeZone: "UTC" };
const identityContext = {
  settings: { notes: { user: { name: "Ada", email: "ada@example.com" } } },
  project: null,
  workspace: null,
  folders: null,
  git: { read: async () => null, identity: async () => ({ name: null, email: null }) },
  redact: (text: string) => text,
} as unknown as SessionNoteContext;
const permissionTexts = permissionWordingTexts();

/**
 * The guarded texts: id -> the text now. A producer returns null while its source does not exist yet; such a text
 * needs no row until it exists, and from then on it needs one.
 */
const producers: Record<string, () => string | null | Promise<string | null>> = {
  ...Object.fromEntries(Object.entries(automationCatalogueDescriptions).map(([name, text]) => [`${name}_description`, () => text])),
  ...Object.fromEntries(Object.entries(browserToolDescriptions).map(([name, text]) => [`${name}_description`, () => text])),
  repository_agent_instructions: () => fileText("AGENTS.md"),
  orchestrator_agent_instructions: () => fileText("config/agents/orchestrator.agent.yaml"),
  reviewer_agent_instructions: () => fileText("config/agents/reviewer.agent.yaml"),
  issue_read_description: () => ISSUE_READ_DESCRIPTION,
  issue_review_description: () => ISSUE_REVIEW_DESCRIPTION,
  delegate_review_requested: () => DELEGATE_REVIEW_ATTRIBUTE,
  system_prompt: () => fileText("config/system_prompt.md"),
  bash_description: () => bashDescription(shell),
  // `write_file` and `edit_file` became ops of `file_write` (docs/specs/reports/2026-12-17-file-tools-merge.md): their rows stay, their source is gone
  write_file_description: () => null,
  edit_file_description: () => null,
  file_write_description: async () => (await permissionTexts).file_write_description!,
  note_project: async () => (await permissionTexts).note_project!,
  note_folders: async () => (await permissionTexts).note_folders!,
  note_git_header: () => GIT_NOTE_HEADER,
  note_git_render: () => renderGitNote([repo]),
  note_environment: () => environmentNote({ now: () => new Date("2026-01-02T03:04:05Z"), system }).text,
  note_user: async () => (await userNote(identityContext))?.text ?? null,
  review_description: () => REVIEW_TOOL_DESCRIPTION,
  pr_reviewer_agent_instructions: () => reviewerInstructions(ReviewDepth.Standard),
  note_names: () => Object.values(NoteName).join("\n"),
};

describe("evidence gate", () => {
  test.each(Object.keys(producers))("%s text is registered once with its hash and a report", async (id) => {
    const text = await producers[id]!();
    const found = rows.filter((row) => row.id === id);
    if (text === null) {
      expect(found.length, `${id}: its source is gone; rows are never removed`).toBeLessThanOrEqual(1);
      return;
    }
    expect(found.length, `${id}: add a row to tests/guards/evidence-gate.json (sha256 ${sha256(text)}) and name the benchmark report`).toBe(1);
    expect(found[0]!.sha256, `${id}: text changed: update the row hash and name the benchmark report in tests/guards/evidence-gate.json (new sha256 ${sha256(text)})`).toBe(sha256(text));
  });

  test("every row names an existing report under docs/specs/reports and has a guarded text; ids are unique", () => {
    expect(new Set(rows.map((row) => row.id)).size).toBe(rows.length);
    for (const row of rows) {
      expect(Object.keys(producers), `${row.id}: no guarded text has this id`).toContain(row.id);
      expect(row.report.startsWith("docs/specs/reports/"), `${row.id}: report must be under docs/specs/reports/`).toBe(true);
      expect(existsSync(join(root, row.report)), `${row.id}: report ${row.report} does not exist`).toBe(true);
    }
  });

  test("rows only grow: no row was deleted (shrink guard)", () => {
    expect(rows.length).toBeGreaterThanOrEqual(MIN_ROWS);
  });
});
