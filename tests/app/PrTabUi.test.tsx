import { afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, spyOn, test } from "bun:test";
import axe from "axe-core";

import { cleanup, fireEvent, releaseDom, render, within } from "./Dom";

import { LayoutScopeKind } from "@agent-harness/app/features/layout/Constants";
import { handOffToChat } from "@agent-harness/app/features/git/PrHandoff";
import { App } from "@agent-harness/app/App";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { DEMO_NO_FORGE_SUFFIX, DEMO_NO_PR_SUFFIX, DEMO_PR_NUMBER } from "@agent-harness/app/demo/PullRequests";
import { getLayout, resetLayouts } from "@agent-harness/app/features/layout/LayoutStore";
import { boxKey, readBox, resetBoxes } from "@agent-harness/app/modules/ComposerApi";
import { resetRightSidebar } from "@agent-harness/app/features/surfaces/RightSidebarState";
import { resetPluginState } from "@agent-harness/app/lib/PluginState";
import { resetSession } from "@agent-harness/app/slots/Session";

releaseDom();
setDefaultTimeout(40_000);

beforeAll(async () => {
  await Promise.all([import("@agent-harness/app/screens/chat/ChatScreen"), import("@agent-harness/app/features/layout/DockviewView")]);
}, 60_000);

const WAIT = { timeout: 15_000 };
const REPO = String.raw`C:\Work\shop-repo`;
type Demo = ReturnType<typeof createDemoBackend>;

// The tab updates from async queries while the tests wait with timers, outside act(): this is not an act environment.
beforeAll(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false; });
beforeEach(() => {
  window.history.replaceState(null, "", "#/chats");
  resetPluginState();
  resetLayouts();
  resetRightSidebar();
});
afterEach(() => {
  cleanup();
  resetSession();
  resetBoxes();
  window.localStorage.clear();
  resetPluginState();
  resetLayouts();
  resetRightSidebar();
});

async function open(repo: string = REPO, prepare?: (demo: Demo) => void) {
  const demo: Demo = createDemoBackend({ validate: true });
  prepare?.(demo);
  const project = await demo.client.projects.create({ name: "Shop", repos: [repo] });
  window.localStorage.setItem("agent-harness-app.sidebar.project", project.id);
  window.location.hash = `#/projects/${project.id}`;
  const view = render(<App connection={{ mode: "demo", client: demo.client, label: "Demo", dispose: () => demo.client.close() }} />);
  const main = await view.findByRole("tab", { name: "Git branches & workspaces" }, WAIT);
  if (main.getAttribute("aria-selected") !== "true") fireEvent.click(main);
  fireEvent.click(await view.findByRole("tab", { name: /^PR/ }, WAIT));
  // The project opens its orchestrator session: the panel then targets that session. Wait for it so the target does not change mid-test.
  await settle(() => { if (!(getLayout({ kind: LayoutScopeKind.Project, id: project.id }).active ?? "").startsWith("chat:")) throw new Error("no focused session"); });
  await new Promise((resolve) => setTimeout(resolve, 400));
  const sessionId = (getLayout({ kind: LayoutScopeKind.Project, id: project.id }).active ?? "").slice("chat:".length);
  const panel = await view.findByRole("tabpanel", { name: /^PR/ }, WAIT);
  return { view, demo, project, panel, sessionId };
}
/** A plain timer poll. Never `expect(element)`: a failed check would serialise the whole DOM. */
async function settle(check: () => unknown): Promise<void> {
  const end = Date.now() + 15_000;
  for (;;) {
    try {
      check();
      return;
    } catch (error) {
      if (Date.now() > end) throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
}
const ready = async (panel: HTMLElement) => { await within(panel).findByRole("region", { name: "Comments" }, WAIT); await settle(() => { if (panel.querySelector("[data-comment]") === null) throw new Error("comments"); }); };

describe("the stack bar of the PR header", () => {
  test("reads the demo stack, lists it, opens a member and is absent without a stack", async () => {
    const { panel } = await open();
    await ready(panel);
    const row = within(panel).getByRole("button", { name: /^Stack #1788, 2 of 4/ });
    expect(row.getAttribute("aria-expanded")).toBe("false");
    fireEvent.click(row);
    const items = within(panel.querySelector("[data-slot=pr-stack]") as HTMLElement).getAllByRole("listitem");
    expect(items.length).toBe(4);
    expect(items[1]?.querySelector("[aria-current]")).not.toBeNull();
    const { PrStackBar } = await import("@agent-harness/app/features/git/PrHeader");
    const opened: number[] = [];
    const stack = { key: "1788", position: 1, size: 2, members: [1788, 1790].map((number) => ({ number, title: "t", url: "u", state: "OPEN" as const, headRef: "h", baseRef: "main", isCurrent: number === 1788 })) };
    const bar = render(<PrStackBar stack={stack} onOpen={(member) => opened.push(member.number)} />);
    fireEvent.click(within(bar.container).getByRole("button", { name: /^Stack #1788, 1 of 2/ }));
    fireEvent.click(within(bar.container).getByRole("button", { name: /#1790/ }));
    expect(opened).toEqual([1790]);
  });

  test("shows no stack row for a pull request without a stack", async () => {
    const { PrHeader } = await import("@agent-harness/app/features/git/PrHeader");
    const pr = { number: 1, title: "t", url: "u", state: "OPEN", headRef: "a", baseRef: "main", updatedAt: "2026-12-21T10:00:00Z", linkedIssues: [] } as never;
    const view = render(<PrHeader pr={pr} stack={null} refreshing={false} onRefresh={() => undefined} />);
    expect(view.container.querySelector("[data-slot=pr-stack]")).toBeNull();
  });
});

describe("the PR tab of an open pull request", () => {
  test("shows the header, the checks summary and the failing callout", async () => {
    const { panel } = await open();
    await ready(panel);
    expect(panel.querySelector("[data-slot=pr-header]")?.textContent).toContain(`#${DEMO_PR_NUMBER}`);
    expect(panel.querySelector("[data-slot=pr-state]")?.textContent).toBe("OPEN");
    expect(panel.querySelector("[data-slot=pr-title]")?.textContent).toBe("Add the search feature");
    await settle(() => expect(panel.querySelector("[data-slot=checks-summary]")?.textContent).toBe("32 passing · 2 failing · 1 pending"));
    expect(panel.querySelector("[data-slot=pr-failing]")?.textContent).toContain("2 failing checks — Inspect details or start an AI fix pass");
  });

  test("opening the tab reads git.pr.detail once and never git.pr.checks or git.pr.comments", async () => {
    const calls = { detail: 0, checks: 0, comments: 0 };
    const { panel } = await open(REPO, (demo) => {
      const pr = demo.client.git.pr;
      for (const [name, key] of [["detail", "detail"], ["checks", "checks"], ["comments", "comments"]] as const) {
        const original = pr[name].bind(pr);
        spyOn(pr, name).mockImplementation(((input: never) => { calls[key] += 1; return original(input); }) as never);
      }
    });
    await ready(panel);
    expect(calls).toEqual({ detail: 1, checks: 0, comments: 0 });
  });

  test("the update branch button clears the BEHIND state", async () => {
    const { panel } = await open();
    await ready(panel);
    fireEvent.click(within(panel).getByRole("button", { name: "Update branch" }));
    await settle(() => expect(within(panel).queryByRole("button", { name: "Update branch" })).toBeNull());
  });

  test("merge asks for confirmation, then the pull request is merged and merging is disabled", async () => {
    const { panel } = await open();
    await ready(panel);
    fireEvent.click(within(panel).getByRole("button", { name: "Merge PR" }));
    const dialog = await within(document.body).findByRole("alertdialog", {}, WAIT);
    fireEvent.click(within(dialog).getByRole("button", { name: "Merge PR" }));
    await settle(() => expect(panel.querySelector("[data-slot=pr-state]")?.textContent).toBe("MERGED"));
    expect((within(panel).getByRole("button", { name: "Merge PR" }) as HTMLButtonElement).disabled).toBe(true);
    expect(panel.querySelector("[data-slot=merge-reason]")?.textContent).toBe("Already merged");
  });

  test("the filter segments count the comments and narrow the threads", async () => {
    const { panel } = await open();
    await ready(panel);
    const filter = within(panel).getByRole("group", { name: "Comment filter" });
    expect([...filter.querySelectorAll("button")].map((one) => one.textContent?.replace(/\s+/g, " ").trim())).toEqual(["All 6", "Humans 5", "Bots 1"]);
    fireEvent.click(within(filter).getByRole("button", { name: /^Bots/ }));
    await settle(() => expect([...panel.querySelectorAll("[data-thread]")].map((one) => (one as HTMLElement).dataset["thread"])).toEqual(["thread-4"]));
    expect(panel.querySelector("[data-slot=bot-badge]")?.textContent).toBe("BOT");
  });

  test("threads are grouped as needs review, conversation and resolved", async () => {
    const { panel } = await open();
    await ready(panel);
    const groups = [...panel.querySelectorAll<HTMLElement>("[data-group]")].map((one) => [one.dataset["group"], [...one.querySelectorAll<HTMLElement>("[data-thread]")].map((row) => row.dataset["thread"])]);
    expect(groups).toEqual([["NEEDS REVIEW", ["thread-1", "thread-3"]], ["CONVERSATION", ["thread-4", "thread-5"]], ["RESOLVED", ["thread-2"]]]);
  });

  test("the file:line badge opens the file in the dock", async () => {
    const { panel } = await open();
    await ready(panel);
    fireEvent.click(within(panel).getByRole("button", { name: "src/index.ts:12" }));
    await settle(() => expect(document.querySelector("[data-slot=file-viewer]")?.getAttribute("data-path")).toBe(`${REPO}/src/index.ts`));
  });

  test("Resolve closes a thread and a reply is added to it", async () => {
    const { panel } = await open();
    await ready(panel);
    fireEvent.click(within(panel).getByRole("button", { name: "Reply to src/index.ts:12" }));
    fireEvent.change(within(panel).getByRole("textbox", { name: "Reply to src/index.ts:12" }), { target: { value: "Done" } });
    fireEvent.click(within(panel).getByRole("button", { name: "Send reply" }));
    await settle(() => { if (within(panel).queryByRole("textbox", { name: "Reply to src/index.ts:12" }) !== null) throw new Error("still replying"); });
    await settle(() => expect(panel.querySelector("[data-thread=thread-1]")?.querySelectorAll("[data-comment]").length).toBe(3));
    fireEvent.click(within(panel).getByRole("button", { name: "Resolve src/index.ts:12" }));
    await settle(() => { if (panel.querySelector("[data-group=RESOLVED] [data-thread=thread-1]") === null) throw new Error(`not resolved: ${panel.querySelector("[data-slot=pr-notice]")?.textContent}`); });
  });

  test("Fix and Address with AI put a grounded prompt in the chat draft, and send nothing", async () => {
    const { panel, sessionId } = await open();
    await ready(panel);
    fireEvent.click(within(panel).getByRole("button", { name: "Address src/index.ts:12 with AI" }));
    const draft = readBox(boxKey(sessionId)).draft;
    expect(draft).toContain(`#${DEMO_PR_NUMBER}`);
    expect(draft).toContain("src/index.ts:12");
    expect(draft).toContain("Can this guard the empty list first?");
    fireEvent.click(within(panel).getByRole("button", { name: "Fix" }));
    expect(readBox(boxKey(sessionId)).draft).toContain("unit / shard 7");
  });

  test("has no axe violations", async () => {
    const { panel } = await open();
    await ready(panel);
    const results = await axe.run(panel, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"], rules: { "color-contrast": { enabled: false } } });
    expect(results.violations.map((one) => `${one.id}: ${one.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
  });
});

describe("the PR tab without a pull request", () => {
  test("a branch with none shows the create form, and a created pull request replaces it", async () => {
    const { panel } = await open(String.raw`C:\Work\shop${DEMO_NO_PR_SUFFIX}`);
    const form = await within(panel).findByRole("textbox", { name: "Pull request title" }, WAIT);
    fireEvent.change(form, { target: { value: "My change" } });
    fireEvent.click(within(panel).getByRole("button", { name: "Create pull request" }));
    await settle(() => expect(panel.querySelector("[data-slot=pr-title]")?.textContent).toBe("My change"));
  });

  test("a repo without a remote shows the setup guidance with Refresh, and has no axe violations", async () => {
    const { panel } = await open(String.raw`C:\Work\shop${DEMO_NO_FORGE_SUFFIX}`);
    await settle(() => expect(panel.querySelector("[data-slot=pr-unavailable]")?.getAttribute("data-reason")).toBe("no_remote"));
    expect(within(panel).getByRole("button", { name: "Refresh" })).toBeTruthy();
    const results = await axe.run(panel, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"], rules: { "color-contrast": { enabled: false } } });
    expect(results.violations.map((one) => one.id)).toEqual([]);
  });
});

describe("the AI handoff", () => {
  test("without a focused session the prompt goes to the new session draft of the project", () => {
    window.location.hash = "#/chats";
    handOffToChat("Fix #7", { projectId: "p1" });
    expect(readBox(boxKey(undefined)).draft).toBe("Fix #7");
    handOffToChat("Then this", { projectId: "p1" });
    expect(readBox(boxKey(undefined)).draft).toBe("Fix #7\n\nThen this");
    expect(window.location.hash).toBe("#/projects/p1/new");
  });
});

describe("the PR pill and the PR dot", () => {
  test("the Changes tab shows #number, the PR tab shows a dot while checks fail, and the pill opens the PR tab", async () => {
    const { view } = await open();
    fireEvent.click(view.getByRole("tab", { name: /^Changes/ }));
    const pill = await view.findByRole("button", { name: `Open pull request #${DEMO_PR_NUMBER}` }, WAIT);
    expect(pill.textContent).toBe(`#${DEMO_PR_NUMBER}`);
    expect(view.getByRole("tab", { name: /^PR/ }).querySelector("[data-slot=pr-attention]") !== null).toBe(true);
    fireEvent.click(pill);
    await settle(() => expect(view.getByRole("tab", { name: /^PR/ }).getAttribute("aria-selected")).toBe("true"));
  });
});

describe("the PR tab watch and load state", () => {
  const spyWatch = (demo: Demo) => {
    const calls = { watch: [] as unknown[], unwatch: [] as unknown[] };
    const pr = demo.client.git.pr;
    const watch = pr.watch.bind(pr);
    const unwatch = pr.unwatch.bind(pr);
    spyOn(pr, "watch").mockImplementation(((input: never) => { calls.watch.push(input); return watch(input); }) as never);
    spyOn(pr, "unwatch").mockImplementation(((input: never) => { calls.unwatch.push(input); return unwatch(input); }) as never);
    return calls;
  };

  test("watches the pull request once with a client id, unwatches on unmount and never polls", async () => {
    let calls!: ReturnType<typeof spyWatch>;
    const { view, panel } = await open(REPO, (demo) => { calls = spyWatch(demo); });
    await ready(panel);
    await new Promise((resolve) => setTimeout(resolve, 1_500));
    expect(calls.watch).toHaveLength(1);
    const input = calls.watch[0] as { clientId: string; prNumber: number; repo: string };
    expect(input.prNumber).toBe(DEMO_PR_NUMBER);
    expect(input.clientId.length).toBeGreaterThan(0);
    expect(calls.unwatch).toHaveLength(0);
    view.unmount();
    await settle(() => { if (calls.unwatch.length !== 1) throw new Error("unwatch"); });
    expect(calls.unwatch[0]).toEqual(input);
  });

  test("a failed refresh keeps the pull request and shows the stale line", async () => {
    let fail = false;
    const { panel } = await open(REPO, (demo) => {
      const pr = demo.client.git.pr;
      const current = pr.current.bind(pr);
      spyOn(pr, "current").mockImplementation(((input: never) => fail ? Promise.reject(new Error("gh went away")) : current(input)) as never);
    });
    await ready(panel);
    fail = true;
    fireEvent.click(within(panel).getByRole("button", { name: "Refresh pull request" }));
    await settle(() => { if (panel.querySelector("[data-slot=pr-stale]") === null) throw new Error("stale"); });
    expect(panel.querySelector("[data-slot=pr-stale]")?.textContent).toContain("gh went away");
    expect(panel.querySelector("[data-slot=checks-summary]")).not.toBeNull();
  });
});
