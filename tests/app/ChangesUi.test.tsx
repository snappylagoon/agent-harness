import { afterEach, describe, expect, test } from "bun:test";

// Dom.ts installs happy-dom: it must be evaluated before React DOM and Base UI load (they read `document` at import).
import { cleanup, fireEvent, render, releaseDom, waitFor, within } from "./Dom";

import { AgentError } from "@agent-harness/client-sdk";
import type { AgentClient } from "@agent-harness/client-sdk";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { LayoutScopeKind } from "@agent-harness/app/features/layout/Constants";
import { getLayout, resetLayouts } from "@agent-harness/app/features/layout/LayoutStore";
import { setDockController } from "@agent-harness/app/features/layout/useDockKeys";
import { TurnDiffPane } from "@agent-harness/app/features/changes/TurnDiffPane";
import { ChangesPane } from "@agent-harness/app/features/changes/ChangesPane";
import { resetChangesTarget } from "@agent-harness/app/features/changes/Focus";
import { TurnChip } from "@agent-harness/app/features/changes/TurnChip";
import { resetSessionFeeds } from "@agent-harness/app/features/chat/SessionFeeds";
import { TurnCard } from "@agent-harness/app/features/chat/TurnCard";
import { TurnStage } from "@agent-harness/app/feed/TurnStage";
import type { TurnView } from "@agent-harness/app/feed/TurnView";

// The Changes pane and the chip of a turn card against a fake client: the list, a file's diff, the undo with its confirmation, a refusal and a folder with no snapshots.

releaseDom();

const TURNS = {
  turns: [
    { turnId: "t1", files: [{ path: "a.txt", status: "added", added: 2, removed: 0 }], added: 2, removed: 0 },
    {
      turnId: "t2",
      files: [
        { path: "src/b.ts", status: "modified", added: 1, removed: 1 },
        { path: "c.txt", status: "deleted", added: 0, removed: 3 },
      ],
      added: 1,
      removed: 4,
    },
  ],
};
const DIFF = { turnId: "t2", files: [{ path: "src/b.ts", status: "modified", added: 1, removed: 1, binary: false, hunks: [{ header: "@@ -1 +1 @@", lines: [{ kind: "removed", text: "old line" }, { kind: "added", text: "new line" }] }] }] };

const BRANCH = { repos: [{ repo: "web", branch: "feat", base: "main", files: [{ path: "src/b.ts", status: "modified", added: 1, removed: 1 }], truncated: true, omitted: 4 }] };

type Fake = { client: AgentClient; calls: { method: string; params: unknown }[] };

/** The three methods of the F6b wire; the host's answers are the arguments. */
function fake(list: unknown, undo: () => unknown = () => ({ undone: [{ path: "src/b.ts", status: "modified" }] })): Fake {
  const calls: Fake["calls"] = [];
  const note = <T,>(method: string, answer: () => T) => async (params: unknown): Promise<T> => {
    calls.push({ method, params });
    return answer();
  };
  const branchChanges = { list: note("branchList", () => BRANCH), diff: note("branchDiff", () => ({ ...DIFF.files[0], repo: "web", truncated: false })) };
  const turnChanges = { list: note("list", () => list), diff: note("diff", () => DIFF), undo: note("undo", undo) };
  return { client: { sessions: { turnChanges, branchChanges, watch: () => ({ [Symbol.asyncIterator]: () => ({ next: () => new Promise<never>(() => undefined) }), cursor: null }) }, events: { read: async () => ({ head: 0 }) } } as unknown as AgentClient, calls };
}

const mount = (client: AgentClient, children: React.ReactNode) =>
  render(
    <ClientProvider value={{ mode: "demo", client, label: "Fake" }}>
      <QueryClientProvider client={createQueryClient()}>{children}</QueryClientProvider>
    </ClientProvider>,
  );

/** The element of `selector`, waited for (a null answer does not make `waitFor` wait). */
const found = (root: HTMLElement, selector: string): Promise<HTMLElement> =>
  waitFor(() => {
    const element = root.querySelector<HTMLElement>(selector);
    if (element === null) {
      throw new Error(`no ${selector}`);
    }
    return element;
  });
const confirmDialog = (): Promise<HTMLElement> => waitFor(() => within(document.body).getByRole("alertdialog"));

afterEach(() => {
  cleanup();
  resetSessionFeeds();
  resetChangesTarget();
  setDockController(null);
  resetLayouts();
});

describe("ChangesPane", () => {
  test("lists the turns newest first with their files and counts", async () => {
    const view = mount(fake(TURNS).client, <ChangesPane sessionId="s1" />);
    await waitFor(() => view.container.querySelector("[data-slot=changes-turn]")!);
    const turns = [...view.container.querySelectorAll<HTMLElement>("[data-slot=changes-turn]")];
    expect(turns.map((one) => one.dataset["turnId"])).toEqual(["t2", "t1"]);
    expect(turns[0]!.textContent).toContain("2 files +1 -4");
    expect([...turns[0]!.querySelectorAll("[data-slot=changes-file]")].map((one) => one.getAttribute("data-path"))).toEqual(["src/b.ts", "c.txt"]);
  });

  test("a file opens its diff", async () => {
    const { client, calls } = fake(TURNS);
    const view = mount(client, <ChangesPane sessionId="s1" />);
    const open = await found(view.container, "[data-path='src/b.ts']");
    fireEvent.click(open);
    const diff = await found(view.container, "[data-slot=changes-diff]");
    expect(diff.textContent).toContain("old line");
    expect(diff.querySelectorAll(".cm-content")[1]?.textContent).toContain("new line");
    expect(calls.find((call) => call.method === "diff")?.params).toEqual({ sessionId: "s1", turnId: "t2", path: "src/b.ts" });
  });

  test("an undo asks first, naming the files, and calls the host only when confirmed", async () => {
    const { client, calls } = fake(TURNS);
    const view = mount(client, <ChangesPane sessionId="s1" />);
    const turn = await found(view.container, "[data-turn-id=t2]");
    fireEvent.click(within(turn).getByRole("button", { name: "Undo" }));
    const dialog = await confirmDialog();
    expect(dialog.textContent).toContain("src/b.ts, c.txt");
    expect(calls.some((call) => call.method === "undo")).toBe(false);
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm undo" }));
    await waitFor(() => expect(calls.find((call) => call.method === "undo")?.params).toEqual({ sessionId: "s1", turnId: "t2", after: false }));
  });

  test("'Undo this and later turns' names the files of every later turn and sends after", async () => {
    const { client, calls } = fake(TURNS);
    const view = mount(client, <ChangesPane sessionId="s1" />);
    const turn = await found(view.container, "[data-turn-id=t1]");
    fireEvent.click(within(turn).getByRole("button", { name: "Undo this and later turns" }));
    const dialog = await confirmDialog();
    expect(dialog.textContent).toContain("src/b.ts, c.txt, a.txt");
    fireEvent.click(within(dialog).getByRole("button", { name: "Confirm undo" }));
    await waitFor(() => expect(calls.find((call) => call.method === "undo")?.params).toEqual({ sessionId: "s1", turnId: "t1", after: true }));
  });

  test("a refused undo shows the conflict and nothing else changes", async () => {
    const refuse = (): never => {
      throw new AgentError({ code: "turn_changes_conflict", message: "refused", status: 409, details: { conflicts: ["src/b.ts"], overlap: [] } });
    };
    const view = mount(fake(TURNS, refuse).client, <ChangesPane sessionId="s1" />);
    const turn = await found(view.container, "[data-turn-id=t2]");
    fireEvent.click(within(turn).getByRole("button", { name: "Undo" }));
    fireEvent.click(within(await confirmDialog()).getByRole("button", { name: "Confirm undo" }));
    const conflict = await found(view.container, "[data-slot=changes-conflict]");
    expect(conflict.textContent).toContain("src/b.ts");
    expect(view.container.querySelectorAll("[data-slot=changes-turn]")).toHaveLength(2);
  });

  test("a folder with no snapshots says why", async () => {
    const view = mount(fake({ off: "no_folder" }).client, <ChangesPane sessionId="s1" />);
    const off = await found(view.container, "[data-slot=changes-off]");
    expect(off.textContent).toContain("no working folder");
  });
});

describe("TurnChip", () => {
  test("shows the counts of its turn once, from the session's list", async () => {
    const { client, calls } = fake(TURNS);
    const view = mount(
      client,
      <>
        <TurnChip sessionId="s1" turnId="t2" />
        <TurnChip sessionId="s1" turnId="t1" />
        <TurnChip sessionId="s1" turnId="t_none" />
      </>,
    );
    await waitFor(() => expect(view.container.querySelectorAll("[data-slot=turn-changes-chip]")).toHaveLength(2));
    expect([...view.container.querySelectorAll("[data-slot=turn-changes-chip]")].map((one) => one.textContent)).toEqual(["2 files changed+1 -4Review", "1 file changed+2 -0Review"]);
    expect(calls.filter((call) => call.method === "list")).toHaveLength(1);
  });
});

describe("the chip on a TurnCard", () => {
  const view = (turnId: string): TurnView => ({
    turnId,
    state: TurnStage.FinalAnswer,
    live: false,
    userText: "make files",
    userMessages: [{ messageId: null, text: "make files", attachments: [] }],
    attachments: [],
    trigger: null,
    jobId: null,
    delegateResults: [],
    parts: [{ kind: "text", text: "done" }],
    tools: {},
    streaming: "",
    reasoning: "",
    error: null,
    retrying: null,
    usage: null,
    model: null,
    answerMessageId: null,
    userMessageId: null,
    separators: [],
    skillLoads: [],
    skillChecks: [],
  });
  const actions = { onCancel: () => undefined, onRetry: () => undefined, onRegenerate: () => undefined, onEdit: () => undefined, onBranch: () => undefined, onShowTimeline: () => undefined };

  test("an ended turn that changed files shows it, and a turn that did not shows none", async () => {
    const ui = mount(
      fake(TURNS).client,
      <>
        <TurnCard view={view("t2")} sessionId="s1" isLast busy={false} actions={actions} />
        <TurnCard view={view("t0")} sessionId="s1" isLast={false} busy={false} actions={actions} />
      </>,
    );
    const chip = await found(ui.container, "[data-slot=turn-changes-chip]");
    expect(chip.textContent).toBe("2 files changed+1 -4Review");
    expect(ui.container.querySelectorAll("[data-slot=turn-changes-chip]")).toHaveLength(1);
  });
});

describe("ChangesPane branch view", () => {
  test("Turns is the default; the switch shows the branch files with the cut marker and opens one diff", async () => {
    const { client, calls } = fake(TURNS);
    const view = mount(client, <ChangesPane sessionId="s1" />);
    await found(view.container, "[data-slot=changes-turn]");
    expect(calls.some((call) => call.method === "branchList")).toBe(false);
    fireEvent.click(within(view.container).getByRole("button", { name: "Branch" }));
    const repo = await found(view.container, "[data-slot=branch-repo]");
    expect(repo.textContent).toContain("1 of 5 files (list cut)");
    expect(repo.textContent).toContain("4 files not shown");
    fireEvent.click(within(repo).getByRole("button", { name: /src\/b\.ts/ }));
    await found(view.container, "[data-slot=changes-diff]");
    expect(calls.find((call) => call.method === "branchDiff")?.params).toEqual({ sessionId: "s1", path: "src/b.ts", repo: "web" });
  });
});


describe("inline file review", () => {
  test("expansion lists the files and a second press collapses them", async () => {
    const ui = mount(fake(TURNS).client, <TurnChip sessionId="s1" turnId="t2" />);
    const summary = await found(ui.container, "[aria-expanded]");
    expect(ui.container.querySelector("[data-slot=turn-changed-file]")).toBeNull();
    fireEvent.click(summary);
    expect([...ui.container.querySelectorAll("[data-slot=turn-changed-file]")].map((row) => row.getAttribute("title"))).toEqual(["src/b.ts", "c.txt"]);
    fireEvent.click(summary);
    expect(summary.getAttribute("aria-expanded")).toBe("false");
    expect(ui.container.querySelector("[data-slot=turn-changed-file]")).toBeNull();
  });
  test("a file tab loads the requested historical file into read-only CodeMirror editors", async () => {
    const { client, calls } = fake(TURNS);
    const ui = mount(client, <TurnDiffPane sessionId="s1" turnId="t2" path="src/b.ts" />);
    await found(ui.container, ".cm-mergeView");
    expect([...ui.container.querySelectorAll(".cm-content")].map((editor) => editor.textContent)).toEqual(["old line", "new line"]);
    expect([...ui.container.querySelectorAll(".cm-content")].every((editor) => editor.getAttribute("contenteditable") === "false")).toBe(true);
    expect(calls.find((call) => call.method === "diff")?.params).toEqual({ sessionId: "s1", turnId: "t2", path: "src/b.ts" });
  });
});

test("choosing an inline file opens its snapshot tab, while Review focuses the first file", async () => {
  const scope = { kind: LayoutScopeKind.Session, id: "file-review-test" };
  setDockController({ scope, api: () => null });
  const ui = mount(fake(TURNS).client, <TurnChip sessionId="s1" turnId="t2" />);
  fireEvent.click(await found(ui.container, "[aria-expanded]"));
  fireEvent.click(within(ui.container).getByTitle("c.txt"));
  let doc = getLayout(scope);
  expect(doc.panes[doc.active!]).toMatchObject({ sessionId: "s1", turnId: "t2", path: "c.txt" });
  fireEvent.click(within(ui.container).getByRole("button", { name: "Review" }));
  doc = getLayout(scope);
  expect(doc.panes[doc.active!]?.path).toBe("src/b.ts");
});
