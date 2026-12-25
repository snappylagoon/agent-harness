import { afterEach, beforeAll, beforeEach, describe, expect, setDefaultTimeout, test } from "bun:test";

import { cleanup, fireEvent, pressTab, releaseDom, render, within } from "./Dom";

import type { AgentClient } from "@agent-harness/client-sdk";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { DEMO_NO_FORGE_SUFFIX } from "@agent-harness/app/demo/PullRequests";
import { boxKey, readBox, resetBoxes } from "@agent-harness/app/modules/ComposerApi";
import { IssuesLayout, IssuesView } from "@agent-harness/app/features/issues/IssuesView";

releaseDom();
setDefaultTimeout(30_000);
beforeAll(() => { (globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = false; });
afterEach(() => cleanup());
beforeEach(() => { window.location.hash = "#/chats"; resetBoxes(); });

const WAIT = { timeout: 10_000 };
const REPO = String.raw`C:\Work\shop-repo`;

/** The view on the demo tracker. `wrap` changes the client (for example the capabilities of an answer). */
async function open(options: { repo?: string; layout?: IssuesLayout; wrap?: (client: AgentClient) => AgentClient; onOpenFullWidth?: () => void; scope?: { projectId: string; sessionId?: string } } = {}) {
  const demo = createDemoBackend({ validate: true });
  const repo = options.repo ?? REPO;
  const project = await demo.client.projects.create({ name: "Shop", repos: [repo] });
  const client = options.wrap?.(demo.client) ?? demo.client;
  const view = render(
    <ClientProvider value={{ client, mode: "demo", label: "Demo" }}>
      <QueryClientProvider client={createQueryClient()}>
        <div className="flex h-96 flex-col"><IssuesView target={{ projectId: project.id }} repo={repo} layout={options.layout ?? IssuesLayout.Compact} {...(options.scope === undefined ? {} : { scope: options.scope })} {...(options.onOpenFullWidth === undefined ? {} : { onOpenFullWidth: options.onOpenFullWidth })} /></div>
      </QueryClientProvider>
    </ClientProvider>,
  );
  return view;
}
/** The issue rows (not the `option` elements of the selects). */
const rows = (view: ReturnType<typeof render>): HTMLElement[] => [...view.container.querySelectorAll<HTMLElement>("li[data-issue]")];
const countText = (view: ReturnType<typeof render>) => view.container.querySelector("[data-slot=issues-count]")?.textContent;
const waitFor = async (check: () => boolean): Promise<void> => {
  const end = Date.now() + 10_000;
  while (!check()) {
    if (Date.now() > end) throw new Error("timeout");
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
};
/** Picks one option of the State select: a popup in the document body (the issue list is a listbox too, so the helper `choosePopupOption` finds two). */
const chooseState = async (view: ReturnType<typeof render>, name: string) => {
  fireEvent.click(view.getByRole("combobox", { name: "State" }));
  await waitFor(() => within(document.body).queryByRole("option", { name }) !== null);
  pressTab(within(document.body).getByRole("option", { name }));
};
const ready = (view: ReturnType<typeof render>) => waitFor(() => rows(view).length > 0);
const select = async (view: ReturnType<typeof render>, key: string) => {
  await ready(view);
  fireEvent.click(view.container.querySelector(`[data-issue="${key}"]`)!);
  await waitFor(() => view.container.querySelector(`[data-slot=issue-detail][data-issue="${key}"]`) !== null);
};

describe("the Issues list", () => {
  test("shows a row per open issue of the demo tracker", async () => {
    const view = await open();
    await ready(view);
    expect([rows(view).length, countText(view)]).toEqual([19, "19 issues"]);
  });

  test("a filter change reads again with the new filter", async () => {
    const view = await open();
    await ready(view);
    await chooseState(view, "Closed");
    await waitFor(() => rows(view).length === 9);
    expect(rows(view).every((row) => row.getAttribute("data-state") === "closed")).toBe(true);
  });

  test("Next shows the following page and Previous the one before", async () => {
    const view = await open();
    await ready(view);
    await chooseState(view, "All");
    await waitFor(() => rows(view).length === 25);
    fireEvent.click(view.getByRole("button", { name: "Next" }));
    await waitFor(() => rows(view).length === 3);
    fireEvent.click(view.getByRole("button", { name: "Previous" }));
    await waitFor(() => rows(view).length === 25);
  });

  test("a row marks the selected issue with aria-selected", async () => {
    const view = await open({ layout: IssuesLayout.Wide });
    await ready(view);
    fireEvent.click(view.container.querySelector('[data-issue="#1507"]')!);
    await waitFor(() => view.container.querySelector('[data-issue="#1507"]')?.getAttribute("aria-selected") === "true");
    expect(view.container.querySelectorAll('[aria-selected="true"]').length).toBe(1);
  });
});

describe("the Issue detail", () => {
  test("renders the body as Markdown", async () => {
    const view = await open({ layout: IssuesLayout.Wide });
    await select(view, "#1512");
    expect((await view.findByRole("heading", { name: "Steps to reproduce" }, WAIT)).tagName).toMatch(/^H\d$/);
  });

  test("the Humans filter hides the comments of bots", async () => {
    const view = await open({ layout: IssuesLayout.Wide });
    await select(view, "#1507");
    await waitFor(() => view.container.querySelectorAll("[data-comment]").length === 3);
    expect(view.container.querySelectorAll("[data-slot=bot-badge]").length).toBe(1);
    fireEvent.click(view.getByRole("button", { name: /^Humans/ }));
    expect([view.container.querySelectorAll("[data-comment]").length, view.container.querySelectorAll("[data-slot=bot-badge]").length]).toEqual([2, 0]);
  });

  test("Load more reads the next page of comments", async () => {
    const view = await open({ layout: IssuesLayout.Wide });
    await select(view, "#1507");
    fireEvent.click(await view.findByRole("button", { name: "Load more comments" }, WAIT));
    await waitFor(() => view.container.querySelectorAll("[data-comment]").length === 4);
    expect(view.queryByRole("button", { name: "Load more comments" })).toBeNull();
  });

  test("the compact layout replaces the list with the detail, and Back returns", async () => {
    const view = await open();
    await select(view, "#1507");
    expect(rows(view).length).toBe(0);
    fireEvent.click(view.getByRole("button", { name: "Back to issues" }));
    await ready(view);
    expect(rows(view).length).toBe(19);
  });
});

describe("the chat actions of the issue detail", () => {
  test("Start session writes the new session draft from the issue", async () => {
    const view = await open({ scope: { projectId: "p1" } });
    await select(view, "#1507");
    fireEvent.click(view.getByRole("button", { name: "Start session" }));
    expect(readBox(boxKey(undefined)).draft).toContain("#1507");
  });

  test("Reference in chat adds an issue pill to the focused session draft", async () => {
    const view = await open({ scope: { projectId: "p1", sessionId: "s1" } });
    await select(view, "#1507");
    fireEvent.click(view.getByRole("button", { name: "Reference in chat" }));
    expect(readBox(boxKey("s1")).draft).toMatch(/^\[#1507 .*\]\(issue:#1507\) $/);
  });

  test("both buttons are off without a project scope", async () => {
    const view = await open();
    await select(view, "#1507");
    expect(["Start session", "Reference in chat"].map((name) => (view.getByRole("button", { name }) as HTMLButtonElement).disabled)).toEqual([true, true]);
  });
});

describe("what the provider supports", () => {
  test.each([
    { labels: true, shown: true },
    { labels: false, shown: false },
  ])("the label filter shows only with the capability (labels $labels)", async ({ labels, shown }) => {
    const wrap = (client: AgentClient): AgentClient => ({
      ...client,
      git: { ...client.git, issues: { ...client.git.issues, list: async (params) => {
        const answer = await client.git.issues.list(params);
        return answer.status === "ok" ? { ...answer, capabilities: { ...answer.capabilities, labels } } : answer;
      } } },
    } as AgentClient);
    const view = await open({ wrap });
    await ready(view);
    expect(view.queryByLabelText("Labels") !== null).toBe(shown);
  });
});

describe("the other states", () => {
  test("a repo without a remote shows the reason and the detail", async () => {
    const view = await open({ repo: String.raw`C:\Work\shop${DEMO_NO_FORGE_SUFFIX}` });
    await waitFor(() => view.container.querySelector("[data-slot=issues-unavailable]") !== null);
    const box = view.container.querySelector<HTMLElement>("[data-slot=issues-unavailable]")!;
    expect([box.getAttribute("data-reason"), within(box).queryByText("this repo has no remote") !== null]).toEqual(["no_remote", true]);
  });

  test("Open full width calls its handler", async () => {
    let calls = 0;
    const view = await open({ onOpenFullWidth: () => { calls += 1; } });
    fireEvent.click(await view.findByRole("button", { name: "Open full width" }, WAIT));
    expect(calls).toBe(1);
  });
});
