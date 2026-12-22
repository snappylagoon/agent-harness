import { afterEach, describe, expect, test } from "bun:test";

import { cleanup, fireEvent, releaseDom, render, waitFor, within } from "./Dom";

import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import type { BoardIssue } from "@agent-harness/app/features/board/Board";
import { BoardView } from "@agent-harness/app/features/board/BoardView";
import { BOARD_THIN_SCROLLBAR } from "@agent-harness/app/features/board/BoardScroll";
import { IssueDialog, ISSUE_BODY_GRID } from "@agent-harness/app/features/board/IssueDialog";
import { IssueMode, headerChipsOf, nextMode, participantsOf } from "@agent-harness/app/features/board/IssueDialogModel";
import { IssueDescription } from "@agent-harness/app/features/board/IssueDescription";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";


releaseDom();
afterEach(() => cleanup());

const issue = (over: Partial<BoardIssue> = {}): BoardIssue =>
  ({ id: "i1", number: 7, title: "Fix the cart", body: "Cart total is wrong", state: "open", closeReason: null, assigneeKind: null, assigneeRef: null, createdByKind: "person", createdByRef: "ana", externalRef: null, position: 0, parentId: null, labels: [], links: [], createdAt: "2026-03-04T10:00:00Z", updatedAt: "t", ...over }) as BoardIssue;

function open(one: BoardIssue, props: { readOnly?: boolean; onMove?: () => void } = {}) {
  const demo = createDemoBackend({ validate: true });
  render(
    <ClientProvider value={{ client: demo.client, mode: "demo", label: "fixture" }}>
      <QueryClientProvider client={createQueryClient()}>
        <IssueDialog issue={one} onClose={() => undefined} onMove={props.onMove ?? (() => undefined)} readOnly={props.readOnly ?? false} />
      </QueryClientProvider>
    </ClientProvider>,
  );
  return waitFor(() => within(document.body).getByRole("dialog"));
}
const slot = (dialog: HTMLElement, name: string): HTMLElement => dialog.querySelector(`[data-slot=${name}]`) as HTMLElement;

describe("task dialog layout", () => {
  test("three parts in order: header, content, footer", async () => {
    const dialog = await open(issue());
    const parts = ["issue-header", "issue-content", "issue-footer"].map((name) => slot(dialog, name));
    expect(parts.every((part) => part !== null)).toBe(true);
    expect(parts.map((part) => part.compareDocumentPosition(parts[2]!) & Node.DOCUMENT_POSITION_FOLLOWING || 0)).toEqual([Node.DOCUMENT_POSITION_FOLLOWING, Node.DOCUMENT_POSITION_FOLLOWING, 0]);
  });

  test.each<[part: string, has: string[], lacks: string[]]>([
    ["issue-dialog", ["flex", "flex-col", "min-h-0", "max-h-[90vh]"], ["overflow-y-auto"]],
    ["issue-header", ["shrink-0"], ["overflow-y-auto"]],
    ["issue-footer", ["shrink-0"], ["overflow-y-auto"]],
    ["issue-content", ["flex-1", "min-h-0", "overflow-y-auto", "@container"], []],
  ])("%s classes", async (part, has, lacks) => {
    const dialog = await open(issue({ state: "closed", closeReason: "completed" }));
    const classes = (part === "issue-dialog" ? dialog : slot(dialog, part)).className.split(/\s+/);
    for (const name of has) {
      expect(classes).toContain(name);
    }
    for (const name of lacks) {
      expect(classes).not.toContain(name);
    }
  });

  test("only the content scrolls, with the thin scrollbar", async () => {
    const dialog = await open(issue());
    const scrolling = [...dialog.querySelectorAll("*")].filter((el) => el.className.toString().split(/\s+/).includes("overflow-y-auto"));
    expect(scrolling).toEqual([slot(dialog, "issue-content")]);
    expect(slot(dialog, "issue-content").className).toContain(BOARD_THIN_SCROLLBAR);
  });

  test("two columns from 42rem of content, one column below it", async () => {
    const dialog = await open(issue());
    const grid = slot(dialog, "issue-body").className;
    expect(grid).toBe(ISSUE_BODY_GRID);
    expect(grid).toContain("grid-cols-1");
    expect(grid).toContain("@2xl:grid-cols-");
  });
});

describe("task dialog sidebar", () => {
  const sections = (dialog: HTMLElement): string[] => [...dialog.querySelectorAll("[data-slot=issue-side-section]")].map((el) => el.getAttribute("aria-label") ?? "");

  test("an empty task shows muted empty texts and no field the model lacks", async () => {
    const dialog = await open(issue());
    expect(sections(dialog)).toEqual(["Assignees", "Labels", "Status", "Relationships", "Participants", "Issue actions"]);
    const text = slot(dialog, "issue-sidebar").textContent ?? "";
    for (const empty of ["No assignees", "No relationships"]) {
      expect(text).toContain(empty);
    }
    expect(within(slot(dialog, "issue-sidebar")).getByRole("button", { name: "Labels for task #7" })).toBeTruthy();
    for (const invented of ["Priority", "Milestone", "Iteration", "Estimate", "Size", "Type", "Development", "Notifications"]) {
      expect(text).not.toContain(invented);
    }
  });

  test("a filled task shows its assignee, worker and parent", async () => {
    const dialog = await open(issue({ assigneeKind: "agent", assigneeRef: "builder", parentId: "p1", links: [{ role: "worker", sessionId: "", turnId: "", jobId: null, agentRef: "builder", createdAt: "t" }] as BoardIssue["links"] }));
    const text = slot(dialog, "issue-sidebar").textContent ?? "";
    for (const shown of ["builder", "Worked by builder", "Part of a parent task"]) {
      expect(text).toContain(shown);
    }
    for (const gone of ["No assignees", "No relationships"]) {
      expect(text).not.toContain(gone);
    }
  });

  test("a read-only dialog has no actions section and no footer button", async () => {
    const dialog = await open(issue(), { readOnly: true });
    expect(sections(dialog)).not.toContain("Issue actions");
    expect(slot(dialog, "issue-footer").children.length).toBe(0);
  });
});

describe("task dialog actions", () => {
  test.each<[state: BoardIssue["state"], button: string, to: string]>([
    ["open", "Close task", "closed"],
    ["in_progress", "Close task", "closed"],
    ["closed", "Reopen task", "open"],
  ])("a %s task offers %s", async (state, button, to) => {
    const moved: string[] = [];
    const dialog = await open(issue({ state, closeReason: state === "closed" ? "completed" : null }), { onMove: ((_one: BoardIssue, target: string) => void moved.push(target)) as () => void });
    fireEvent.click(within(dialog).getByRole("button", { name: button }));
    expect(moved).toEqual([to]);
  });

  test("the pencil starts an edit: fields and Save and Cancel appear, and Cancel ends it", async () => {
    const dialog = await open(issue());
    expect(within(dialog).queryByLabelText("Title")).toBeNull();
    fireEvent.click(within(dialog).getByRole("button", { name: "Edit task" }));
    expect(within(dialog).getByLabelText("Title")).toBeTruthy();
    expect(within(dialog).getByRole("textbox", { name: "Description" })).toBeTruthy();
    expect((within(dialog).getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(within(dialog).getByRole("button", { name: "Cancel" }));
    expect(within(dialog).queryByLabelText("Title")).toBeNull();
    expect(within(dialog).getByRole("button", { name: "Close task" })).toBeTruthy();
  });
});

describe("task dialog model", () => {
  test.each<[mode: IssueMode, event: "edit" | "cancel" | "saved", next: IssueMode]>([
    [IssueMode.View, "edit", IssueMode.Edit],
    [IssueMode.Edit, "cancel", IssueMode.View],
    [IssueMode.Edit, "saved", IssueMode.View],
    [IssueMode.View, "cancel", IssueMode.View],
    [IssueMode.View, "saved", IssueMode.View],
  ])("%s on %s gives %s", (mode, event, next) => {
    expect(nextMode(mode, event)).toBe(next);
  });

  test("header chips exist only for the data there is", () => {
    expect(headerChipsOf({ parentId: null, externalRef: null }, [])).toEqual([]);
    expect(headerChipsOf({ parentId: "p", externalRef: "#12" }, [{ role: "origin" }]).map((chip) => chip.id)).toEqual(["parent", "link", "origin"]);
  });

  test("participants are listed once each, creator first", () => {
    const one = issue({ assigneeKind: "agent", assigneeRef: "builder" });
    const events = [{ actorKind: "person", actorRef: "ana" }, { actorKind: "agent", actorRef: "builder" }, { actorKind: "agent", actorRef: "rev" }];
    expect(participantsOf(one, events).map((p) => p.ref)).toEqual(["ana", "builder", "rev"]);
  });
});

test("task Markdown links references in prose while keeping code and other links literal", () => {
  const opened: number[] = [];
  const text = [
    "## Review",
    "",
    "**See #42** alongside `#2` and [external #3](https://example.com).",
    "",
    "- [x] Tested",
    "",
    "<iframe src='https://example.com'></iframe>",
    "",
    "[blocked](javascript:alert(1))",
  ].join("\n");
  const body = render(<IssueDescription text={text} onOpenIssue={(number) => opened.push(number)} />);
  expect(body.getByRole("heading", { name: "Review" })).toBeTruthy();
  expect(body.container.querySelector("strong")?.textContent).toBe("See #42");
  expect(body.getByRole("checkbox")).toHaveProperty("checked", true);
  expect(body.getByRole("link", { name: "external #3" }).getAttribute("href")).toBe("https://example.com");
  expect(body.queryByRole("button", { name: "#2" })).toBeNull();
  expect(body.container.querySelector("iframe")).toBeNull();
  expect(body.queryByRole("link", { name: "blocked" })).toBeNull();
  fireEvent.click(body.getByRole("button", { name: "#42" }));
  expect(opened).toEqual([42]);
});

test("a task reference opens the matching project issue from another chat board", async () => {
  const { client } = createDemoBackend({ validate: true });
  const project = await client.projects.create({ name: "Reference project" });
  const { session } = await client.sessions.create({ title: "Chat", project: project.id });
  await client.issues.create({ projectId: project.id, title: "Target" });
  await client.issues.create({ sessionId: session.id, title: "Source", body: "See #1." });
  const board = render(
    <ClientProvider value={{ client, mode: "demo", label: "fixture" }}>
      <QueryClientProvider client={createQueryClient()}>
        <BoardView title="Tasks" scope={{ kind: "session", sessionId: session.id }} />
      </QueryClientProvider>
    </ClientProvider>,
  );
  fireEvent.click(await board.findByRole("button", { name: /Source/ }));
  const dialog = within(await board.findByRole("dialog"));
  fireEvent.click(dialog.getByRole("button", { name: "#1" }));
  expect(await dialog.findByRole("heading", { name: "Target #1" })).toBeTruthy();
});

test("a project board can create a milestone and assign a task to it", async () => {
  const { client } = createDemoBackend({ validate: true });
  const project = await client.projects.create({ name: "Release project" });
  const board = render(
    <ClientProvider value={{ client, mode: "demo", label: "fixture" }}>
      <QueryClientProvider client={createQueryClient()}>
        <BoardView title="Tasks" scope={{ kind: "project", projectId: project.id }} />
      </QueryClientProvider>
    </ClientProvider>,
  );
  fireEvent.click(await board.findByRole("button", { name: "Milestones", exact: true }));
  const manage = within(await board.findByRole("dialog"));
  fireEvent.change(manage.getByLabelText("New milestone title"), { target: { value: "Release" } });
  fireEvent.click(manage.getByRole("button", { name: "Create milestone" }));
  fireEvent.click(await manage.findByRole("button", { name: "View tasks" }));
  fireEvent.click(within(board.getByRole("toolbar", { name: "Tools for the tasks" })).getByRole("button", { name: "New task" }));
  const create = within(await board.findByRole("dialog", { name: "New task" }));
  fireEvent.change(create.getByLabelText("Title"), { target: { value: "Ship" } });
  fireEvent.click(create.getByRole("button", { name: "Create task" }));
  expect(await board.findByRole("button", { name: /Ship/ })).toBeTruthy();
  expect((await client.milestones.list({ projectId: project.id })).items).toMatchObject([{ title: "Release", total: 1 }]);
});
