import { afterEach, describe, expect, test } from "bun:test";

import { cleanup, fireEvent, render, waitFor, within } from "./Dom";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";

import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { closeInspect, useInspected } from "@agent-harness/app/features/inspect/Inspect";
import { NewSessionProjectContextNotice, ProjectContextCard, hasProjectContext } from "@agent-harness/app/features/chat/ProjectContextNotice";
import { useProjectContextDraft, contextDraftTransition, ContextDraftEvent } from "@agent-harness/app/features/chat/ProjectContextDraft";
import { projectContextLabels, excludedProjectContextFiles } from "@agent-harness/protocol/ProjectContextKind";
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

  test.each([
    ["mounted", "Inspected: mounted"],
    ["project-only", "The instructions"],
  ])("a %s skill opens where it can be read", async (skill, shown) => {
    const client = {
      projects: { get: async () => ({ projectContext: { contextFiles: [], skills: [skill] } }), context: { get: async () => ({ name: skill, path: `${skill}/SKILL.md`, content: "# Body", truncated: false }) } },
      skills: { list: async () => ({ items: [{ name: "mounted" }] }) },
    };
    function Inspected() {
      const { current } = useInspected();
      return <p>{current?.kind === "skill" ? `Inspected: ${current.name}` : ""}</p>;
    }
    const view = render(
      <QueryClientProvider client={createQueryClient()}>
        <ClientProvider value={{ client } as never}>
          <NewSessionProjectContextNotice projectId="p1" />
          <Inspected />
        </ClientProvider>
      </QueryClientProvider>,
    );
    fireEvent.click(await waitFor(() => view.getByRole("button", { name: skill })));
    await waitFor(() => shown.startsWith("Inspected") ? within(document.body).getByText(shown) : within(document.body).getByRole("document", { name: shown }));
    closeInspect();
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

function EditableContext({ projectId }: { projectId: string }) {
  const draft = useProjectContextDraft(projectId);
  return <><NewSessionProjectContextNotice projectId={projectId} excludedFiles={draft.excludedFiles} onRemove={draft.remove} onRestore={draft.restore} />
    <output aria-label="Selected context metadata">{JSON.stringify(projectContextLabels(draft.excludedFiles))}</output></>;
}

function editableContext() {
  let files = ["repo-a/AGENTS.md", "repo-b/AGENTS.md"];
  let fail = false;
  let reads = 0;
  const client = { projects: { get: async () => {
    reads += 1;
    if (fail) throw new Error("refresh failed");
    return { projectContext: { contextFiles: [...files], skills: [] } };
  } } };
  const queries = createQueryClient();
  const view = render(<QueryClientProvider client={queries}><ClientProvider value={{ client } as never}><EditableContext projectId="p1" /></ClientProvider></QueryClientProvider>);
  return { view, reads: () => reads, fail: (value: boolean) => { fail = value; }, files: (value: string[]) => { files = value; } };
}

test("removing every file changes session metadata and Refresh refetches and restores the complete list", async () => {
  const ui = editableContext();
  fireEvent.click(await ui.view.findByRole("button", { name: "Remove repo-a/AGENTS.md from context" }));
  fireEvent.click(ui.view.getByRole("button", { name: "Remove repo-b/AGENTS.md from context" }));
  expect(within(ui.view.getByRole("region", { name: "Project context" })).getByRole("status").textContent).toContain("Refresh");
  expect(excludedProjectContextFiles(JSON.parse(ui.view.getByLabelText("Selected context metadata").textContent!))).toEqual(["repo-a/AGENTS.md", "repo-b/AGENTS.md"]);
  ui.files(["repo-a/AGENTS.md", "repo-b/AGENTS.md", "repo-c/AGENTS.md"]);
  fireEvent.click(ui.view.getByRole("button", { name: "Refresh project context" }));
  await ui.view.findByRole("button", { name: "repo-c/AGENTS.md" });
  expect(ui.view.getAllByRole("button", { name: /^Remove / })).toHaveLength(3);
  expect(ui.view.getByLabelText("Selected context metadata").textContent).toBe("{}");
  expect(ui.reads()).toBe(2);
});

test("failed Refresh keeps exclusions until a successful retry", async () => {
  const ui = editableContext();
  fireEvent.click(await ui.view.findByRole("button", { name: "Remove repo-a/AGENTS.md from context" }));
  ui.fail(true);
  fireEvent.click(ui.view.getByRole("button", { name: "Refresh project context" }));
  await ui.view.findByRole("alert");
  expect(ui.view.queryByRole("button", { name: "repo-a/AGENTS.md" })).toBeNull();
  ui.fail(false);
  fireEvent.click(ui.view.getByRole("button", { name: "Refresh project context" }));
  await ui.view.findByRole("button", { name: "repo-a/AGENTS.md" });
  expect(ui.view.queryByRole("alert")).toBeNull();
});

test("draft context choices are scoped, duplicate removal is harmless, and refresh only restores its project", () => {
  const a = { kind: ContextDraftEvent.Remove, projectId: "a", name: "AGENTS.md" } as const;
  const state = contextDraftTransition({}, a);
  expect(contextDraftTransition(state, a)).toBe(state);
  const both = contextDraftTransition(state, { ...a, projectId: "b" });
  expect(contextDraftTransition(both, { kind: ContextDraftEvent.Restore, projectId: "a" })).toEqual({ b: ["AGENTS.md"] });
});

test("the in-row X removes context without opening its viewer", () => {
  const name = "a-long-repository-name/AGENTS.md";
  const opened: unknown[] = [];
  const removed: string[] = [];
  const view = render(<ProjectContextCard summary={{ contextFiles: [name], skills: [] }} onOpen={(ref) => opened.push(ref)} onRemove={(file) => removed.push(file)} />);
  const close = view.getByRole("button", { name: `Remove ${name} from context` });
  const row = close.closest<HTMLElement>("[data-slot=project-context-row]")!;
  expect(within(row).getByRole("button", { name })).toBeTruthy();
  expect(close.textContent).toBe("");
  fireEvent.click(close);
  expect(removed).toEqual([name]);
  expect(opened).toEqual([]);
});
