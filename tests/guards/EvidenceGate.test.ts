import { CALL_LOADED_TOOL_DESCRIPTION } from "@agent-harness/agent/harness/cli/Host";
import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { existsSync, readFileSync } from "node:fs";
import { join } from "node:path";

import { REVIEW_TOOL_DESCRIPTION } from "@agent-harness/plugin-code-review";
import type { ShellSpec } from "@agent-harness/agent/tools/Shell";
import { DELEGATE_REVIEW_ATTRIBUTE } from "@agent-harness/agent";
import { ISSUE_READ_DESCRIPTION, ISSUE_REVIEW_DESCRIPTION } from "@agent-harness/sessions";
import { bashDescription } from "@agent-harness/agent/tools/Bash";
import { environmentNote } from "@agent-harness/host/EnvironmentNote";
import { GIT_NOTE_HEADER, gitSection } from "@agent-harness/host/GitNote";
import { NoteName } from "@agent-harness/host/NoteName";
import type { SessionNoteContext } from "@agent-harness/host/Notes";
import { yamlText } from "@agent-harness/core";
import { userNote } from "@agent-harness/host/UserNote";
import { permissionWordingTexts } from "../support/PermissionWording";
import { automationCatalogueDescriptions } from "../../packages/host/src/automation/CatalogueTools";
import { browserToolDescriptions } from "@agent-harness/plugin-browser-tools";
import { PERSONALITY_SEEDS } from "@agent-harness/plugin-council";


type Row = { readonly id: string; readonly kind: string; readonly sha256: string; readonly report: string };

const root = join(import.meta.dir, "..", "..");
const rows: Row[] = JSON.parse(readFileSync(join(import.meta.dir, "evidence-gate.json"), "utf8"));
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

const producers: Record<string, () => string | null | Promise<string | null>> = {
  ...Object.fromEntries(PERSONALITY_SEEDS.map(({ id, text }) => [`personality_${id}`, () => text])),
  ...Object.fromEntries(Object.entries(automationCatalogueDescriptions).map(([name, text]) => [`${name}_description`, () => text])),
  ...Object.fromEntries(Object.entries(browserToolDescriptions).map(([name, text]) => [`${name}_description`, () => text])),
  repository_agent_instructions: () => fileText("AGENTS.md"),
  orchestrator_agent_instructions: () => fileText("config/agents/orchestrator.agent.yaml"),
  call_loaded_tool_description: () => CALL_LOADED_TOOL_DESCRIPTION,
  agha_agent_instructions: () => fileText("config/agents/assistant.agent.yaml"),
  agha_research_skill: () => fileText("config/skills/agha-research/SKILL.md"),
  agha_code_review_skill: () => fileText("config/skills/agha-code-review/SKILL.md"),
  agha_gated_review_skill: () => fileText("config/skills/agha-code-review/references/gated-review.md"),
  agha_index_skill: () => fileText("config/skills/agha/SKILL.md"),
  agha_shell_files_skill: () => fileText("config/skills/agha-shell-files/SKILL.md"),
  agha_orchestrator_skill: () => fileText("config/skills/agha-orchestrator/SKILL.md"),
  reviewer_agent_instructions: () => fileText("config/agents/reviewer.agent.yaml"),
  issue_read_description: () => ISSUE_READ_DESCRIPTION,
  issue_review_description: () => ISSUE_REVIEW_DESCRIPTION,
  delegate_review_requested: () => DELEGATE_REVIEW_ATTRIBUTE,
  system_prompt: () => fileText("config/system_prompt.md"),
  bash_description: () => bashDescription(shell),
  write_file_description: () => null,
  edit_file_description: () => null,
  file_write_description: async () => (await permissionTexts).file_write_description!,
  note_project: async () => (await permissionTexts).note_project!,
  note_folders: async () => (await permissionTexts).note_folders!,
  note_git_header: () => GIT_NOTE_HEADER,
  note_git_render: () => yamlText(gitSection([repo]).fields),
  note_environment: () => yamlText(environmentNote({ system }).fields),
  note_user: async () => yamlText((await userNote(identityContext))!.fields),
  review_description: () => REVIEW_TOOL_DESCRIPTION,
  pr_reviewer_agent_instructions: () => null,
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
