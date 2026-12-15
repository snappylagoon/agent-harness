import { afterEach, beforeAll, beforeEach, describe, expect, test } from "bun:test";

import type { AgentClient } from "@agent-harness/client-sdk";

import { zipSync } from "fflate";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { resetFlags } from "@agent-harness/app/features/settings/Flags";
import { PAGE_SIZE, ScrollPages } from "@agent-harness/app/features/settings/ScrollPages";
import { setNative } from "@agent-harness/app/native/Native";

import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";

// Screens 4 to 9 in the DOM on the demo world: what a person does on each, and that hostile text from a document, a model or a tool reaches
// the page as text. The logic is in ScreensLogic.test.ts and the demo world in DemoScreens.test.ts. One DOM per process: happy-dom can be
// registered once and removed once (Dom.ts), so these tests are registered by `Ui.test.tsx`, which owns that file.

const HOSTILE = `<script>window.pwned=1</script><img src=x onerror="window.pwned=2"> [click](javascript:alert(1)) <iframe src="https://evil.example"></iframe>`;

const demoConnection = (options: { operator?: boolean } = {}): Connection => {
  const demo = createDemoBackend({ validate: true, ...options });
  return { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
};

const open = (hash: string, connection = demoConnection()) => {
  window.location.hash = hash;
  const view = render(<App connection={connection} />);
  return { view, connection, client: connection.client };
};

const settled = async (client: AgentClient, fileId: string): Promise<void> => {
  await waitFor(async () => expect((await client.files.get({ fileId })).ingestState).toBe("ready"), { timeout: 2000 });
};

async function say(client: AgentClient, sessionId: string, text: string): Promise<string> {
  const started = await client.turns.start({ sessionId, message: text });
  const turnId = started.turn!.id;
  for await (const _event of client.turns.follow({ sessionId, turnId })) {
    void _event;
  }
  return turnId;
}

/** Nothing the text could have made active: no script, frame or image element, no event attribute, no javascript link. */
function expectInert(root: HTMLElement): void {
  expect(root.querySelector("script, iframe, img, object, embed")).toBeNull();
  expect([...root.querySelectorAll("*")].flatMap((element) => element.getAttributeNames()).filter((name) => name.startsWith("on"))).toEqual([]);
  expect(root.querySelector("a[href^='javascript:' i]")).toBeNull();
  expect((window as unknown as { pwned?: number }).pwned).toBeUndefined();
}

/** Pick an option of a Base UI Select the way a pointer does (it ignores a bare click): open it, then press, release and click the option. */
async function choose(view: ReturnType<typeof render>, trigger: HTMLElement, name: string): Promise<void> {
  fireEvent.click(trigger);
  const option = await waitFor(() => view.getByRole("option", { name }));
  await new Promise((resolve) => setTimeout(resolve, 50));
  for (const type of ["pointerDown", "mouseDown", "pointerUp", "mouseUp", "click"] as const) {
    fireEvent[type](option);
  }
}

export function screenTests(): void {
  describe("screens 4 to 9", () => {
    beforeEach(() => {
      window.location.hash = "";
      try {
        window.localStorage.clear();
      } catch {
        // no storage: the defaults apply
      }
      resetFlags();
    });
    afterEach(() => cleanup());

    describe("attachments (screen 4)", () => {
      test("a dropped file goes up, shows ingest state, and opens at a page", async () => {
        const connection = demoConnection();
        const { session } = await connection.client.sessions.create({ title: "Docs" });
        const ui = open("#/attachments", connection);
        await waitFor(() => ui.view.getByText("No files in this session yet."));

        const file = new File(["first page\fsecond page"], "report.txt", { type: "text/plain" });
        fireEvent.drop(ui.view.getByRole("group", { name: "Drop files here" }), { dataTransfer: { files: [file] } });
        await waitFor(() => ui.view.getByText("1 of 1 sent"));
        expect(ui.view.getByRole("progressbar", { name: "Upload progress" }).getAttribute("aria-valuenow")).toBe("100");
        await waitFor(() => ui.view.getByText(/ready, 2 parts/), { timeout: 3000 });

        // a citation opens the file at the page it names
        window.location.hash = `#/files/${(await ui.client.files.list({ sessionId: session.id })).items[0]!.id}?unit=1`;
        await waitFor(() => ui.view.getByRole("article", { name: "Page 2" }));
        expect(within(ui.view.getByRole("article", { name: "Page 2" })).getByText("second page")).toBeTruthy();
        fireEvent.click(ui.view.getByText("Previous"));
        await waitFor(() => ui.view.getByRole("article", { name: "Page 1" }));
      });

      test("the picker goes through native.pickFiles; a path is reported, not read", async () => {
        const connection = demoConnection();
        await connection.client.sessions.create({ title: "Docs" });
        const restore = setNative({ notify: async () => {}, openExternal: async () => {}, openPath: async () => false, pickFiles: async () => [new File(["a"], "picked.txt", { type: "text/plain" }), "C:\\docs\\b.pdf"] });
        try {
          const ui = open("#/attachments", connection);
          await waitFor(() => ui.view.getByText("No files in this session yet."));
          fireEvent.click(ui.view.getByText("Choose files"));
          await waitFor(() => expect(ui.view.getAllByText("picked.txt").length).toBeGreaterThan(0));
          expect(ui.view.getByRole("alert").textContent).toContain("C:\\docs\\b.pdf");
        } finally {
          restore();
        }
      });

      test("a failed upload is shown on its row and the next file still goes", async () => {
        const connection = demoConnection();
        await connection.client.sessions.create({ title: "Docs" });
        const ui = open("#/attachments", connection);
        await waitFor(() => ui.view.getByText("No files in this session yet."));
        const big = new File([new Uint8Array(1_048_577)], "big.bin", { type: "application/octet-stream" });
        fireEvent.drop(ui.view.getByRole("group", { name: "Drop files here" }), { dataTransfer: { files: [big, new File(["ok"], "ok.txt", { type: "text/plain" })] } });
        await waitFor(() => ui.view.getByText("2 of 2 sent"));
        expect(ui.view.getAllByText(/At most 1048576 bytes/).length).toBeGreaterThan(0);
        expect(ui.view.getAllByText("done")).toHaveLength(1);
        expect(ui.view.getAllByText("failed")).toHaveLength(1);
      });

      test("delete asks first, then removes the file and says so", async () => {
        const connection = demoConnection();
        const { session } = await connection.client.sessions.create({ title: "Docs" });
        const file = await connection.client.files.attach({ sessionId: session.id, name: "old.txt" }, "x", { contentType: "text/plain" });
        await settled(connection.client, file.id);
        const ui = open("#/attachments", connection);
        fireEvent.click(await waitFor(() => ui.view.getByRole("button", { name: "Delete old.txt" })));
        fireEvent.click(within(ui.view.getByRole("alertdialog", { name: "Delete old.txt?" })).getByRole("button", { name: "Keep it" }));
        expect(ui.view.getByText("old.txt")).toBeTruthy();
        fireEvent.click(ui.view.getByRole("button", { name: "Delete old.txt" }));
        fireEvent.click(within(ui.view.getByRole("alertdialog")).getByRole("button", { name: "Delete for good" }));
        await waitFor(() => ui.view.getByText("No files in this session yet."));
        await waitFor(() => ui.view.getByText("Deleted old.txt."));
      });

      test("the text of a file is shown as text", async () => {
        const connection = demoConnection();
        const { session } = await connection.client.sessions.create({});
        const file = await connection.client.files.attach({ sessionId: session.id, name: "evil.txt" }, HOSTILE, { contentType: "text/plain" });
        await settled(connection.client, file.id);
        const ui = open(`#/files/${file.id}?unit=0`, connection);
        const article = await waitFor(() => ui.view.getByRole("article", { name: "Section 1" }));
        expect(article.textContent).toContain("<script>window.pwned=1</script>");
        expectInert(article);
      });
    });

    describe("search and memory (screen 5)", () => {
      async function seeded() {
        const connection = demoConnection();
        const { session } = await connection.client.sessions.create({ title: "Pets" });
        await say(connection.client, session.id, "remember: the cat is called Tom");
        const file = await connection.client.files.attach({ sessionId: session.id, name: "zoo.txt" }, "lions\fgiraffes live in the savanna", { contentType: "text/plain" });
        await settled(connection.client, file.id);
        return { connection, session, file };
      }

      test("a history hit cites the file and page and links to it; the mode changes what the box means", async () => {
        const { connection, file } = await seeded();
        const ui = open("#/search", connection);
        expect(await ui.view.findByLabelText("Query")).toBeTruthy(); // the screen is a lazy chunk: it is there a tick after the render
        fireEvent.click(ui.view.getByRole("tab", { name: "grep" }));
        expect(ui.view.getByLabelText("Pattern")).toBeTruthy();
        fireEvent.click(ui.view.getByRole("tab", { name: "keyword" }));
        fireEvent.change(ui.view.getByLabelText("Query"), { target: { value: "savanna" } });
        fireEvent.click(ui.view.getByRole("button", { name: "Search" }));
        const link = await waitFor(() => ui.view.getByText("zoo.txt, Page 2"));
        expect(link.getAttribute("href")).toBe(`#/files/${file.id}?unit=1`);
        expect(ui.view.getByText(/1 hits, mode keyword/)).toBeTruthy();
      });

      test("the session picker (a Select) switches the facts shown to another session", async () => {
        const { connection, session } = await seeded();
        const { session: other } = await connection.client.sessions.create({ title: "Plants" });
        await say(connection.client, other.id, "remember: the fern likes shade");
        const ui = open(`#/memory?session=${session.id}`, connection);
        await waitFor(() => ui.view.getByText("the cat is called Tom"));
        await choose(ui.view, ui.view.getByRole("combobox", { name: "Session" }), "Plants");
        await waitFor(() => ui.view.getByText("the fern likes shade"));
        await waitUntilGone(() => ui.view.queryByText("the cat is called Tom"));
      });

      test("a bad pattern is reported", async () => {
        const { connection } = await seeded();
        const ui = open("#/search", connection);
        fireEvent.click(await ui.view.findByRole("tab", { name: "grep" }));
        fireEvent.change(ui.view.getByLabelText("Pattern"), { target: { value: "(" } });
        fireEvent.click(ui.view.getByRole("button", { name: "Search" }));
        await waitFor(() => expect(ui.view.getByRole("alert").textContent).toContain("Not a regular expression"));
      });

      test("memory search cites the session of the fact", async () => {
        const { connection, session } = await seeded();
        const ui = open("#/search", connection);
        fireEvent.click(await ui.view.findByRole("button", { name: "Memory" }));
        fireEvent.click(ui.view.getByRole("tab", { name: "keyword" }));
        fireEvent.change(ui.view.getByLabelText("Query"), { target: { value: "tom" } });
        fireEvent.click(ui.view.getByRole("button", { name: "Search" }));
        const link = await waitFor(() => ui.view.getByText(`Fact in session ${session.id}`));
        expect(link.getAttribute("href")).toBe(`#/memory?session=${session.id}`);
      });

      test("edit opens a dialog, keeps the old fact as history in a sheet, and says so", async () => {
        const { connection, session } = await seeded();
        const ui = open(`#/memory?session=${session.id}`, connection);
        await waitFor(() => ui.view.getByText("the cat is called Tom"));
        fireEvent.click(ui.view.getByRole("button", { name: "Edit" }));
        const dialog = within(ui.view.getByRole("dialog", { name: "Edit the fact" }));
        fireEvent.change(dialog.getByLabelText("Fact statement"), { target: { value: "the cat is called Tim" } });
        fireEvent.click(dialog.getByRole("button", { name: "Save" }));
        await waitFor(() => ui.view.getByText("the cat is called Tim"));
        expect(ui.view.queryByText("the cat is called Tom")).toBeNull();
        await waitFor(() => ui.view.getByText(/The old one is kept as history/));

        fireEvent.click(ui.view.getByRole("button", { name: "History" }));
        const sheet = await waitFor(() => ui.view.getByRole("dialog", { name: "History of the fact" }));
        await waitFor(() => within(sheet).getByText("the cat is called Tom"));
      });

      test("remove asks first; the removal reinstates the version it replaced", async () => {
        const { connection, session } = await seeded();
        const fact = (await connection.client.memory.facts.list({ sessionId: session.id, includeSuperseded: false })).items[0]!;
        await connection.client.memory.facts.edit({ memoryId: fact.id, statement: "the cat is called Tim", tags: [] });
        const ui = open(`#/memory?session=${session.id}`, connection);
        await waitFor(() => ui.view.getByText("the cat is called Tim"));
        fireEvent.click(ui.view.getByRole("button", { name: "Remove" }));
        const dialog = within(ui.view.getByRole("alertdialog", { name: "Remove this fact?" }));
        fireEvent.click(dialog.getByRole("button", { name: "Keep it" }));
        expect(ui.view.getByText("the cat is called Tim")).toBeTruthy();

        fireEvent.click(ui.view.getByRole("button", { name: "Remove" }));
        fireEvent.click(within(ui.view.getByRole("alertdialog", { hidden: true })).getByRole("button", { name: "Remove for good" }));
        await waitUntilGone(() => ui.view.queryByText("the cat is called Tim"));
        await waitFor(() => ui.view.getByText("the cat is called Tom"));
      });

      test("a fact can be added by hand, and the table filters and sorts", async () => {
        const { connection, session } = await seeded();
        const ui = open(`#/memory?session=${session.id}`, connection);
        await waitFor(() => ui.view.getByText("the cat is called Tom"));
        fireEvent.click(ui.view.getByRole("button", { name: "Add fact" }));
        const dialog = within(ui.view.getByRole("dialog", { name: "Add a fact" }));
        fireEvent.change(dialog.getByLabelText("New fact"), { target: { value: "Tom likes fish" } });
        fireEvent.click(dialog.getByRole("button", { name: "Add" }));
        await waitFor(() => ui.view.getByText("Tom likes fish"));
        await waitFor(() => ui.view.getByText("Fact added."));

        fireEvent.change(ui.view.getByLabelText("Filter facts"), { target: { value: "fish" } });
        expect(ui.view.queryByText("the cat is called Tom")).toBeNull();
        fireEvent.change(ui.view.getByLabelText("Filter facts"), { target: { value: "zzz" } });
        expect(ui.view.getByText("No fact matches the filter.")).toBeTruthy();
        fireEvent.change(ui.view.getByLabelText("Filter facts"), { target: { value: "" } });
        fireEvent.click(ui.view.getByRole("button", { name: "Fact" }));
        const rows = () => [...ui.view.container.querySelectorAll("tbody tr")].map((row) => row.textContent ?? "");
        expect(rows()[0]).toContain("the cat is called Tom");
        fireEvent.click(ui.view.getByRole("button", { name: "Fact" }));
        expect(rows()[0]).toContain("Tom likes fish");
      });

      test("a snippet from a message is shown as text", async () => {
        const connection = demoConnection();
        const { session } = await connection.client.sessions.create({});
        await say(connection.client, session.id, HOSTILE);
        const ui = open("#/search", connection);
        fireEvent.click(await ui.view.findByRole("tab", { name: "grep" }));
        fireEvent.change(ui.view.getByLabelText("Pattern"), { target: { value: "pwned" } });
        fireEvent.click(ui.view.getByRole("button", { name: "Search" }));
        await waitFor(() => ui.view.getByLabelText("Results"));
        expectInert(ui.view.getByLabelText("Results"));
      });
    });

    describe("branches, sub-agents and summaries (screen 6)", () => {
      test("the session settings dialog shows the sub-agent tree, the branches, the summary and the usage; the header holds none of them", async () => {
        const connection = demoConnection();
        const { session } = await connection.client.sessions.create({ title: "Lead" });
        const first = await say(connection.client, session.id, "please delegate the research");
        await say(connection.client, session.id, "and then summarise");
        await connection.client.sessions.regenerate({ sessionId: session.id, turnId: first });
        const ui = open(`#/sessions/${session.id}`, connection);
        const header = await waitFor(() => {
          const found = document.querySelector<HTMLElement>('section[aria-label="Chat panel"] > header');
          if (found === null) {
            throw new Error("the chat header is not there yet");
          }
          return found;
        });
        expect(within(header).queryByLabelText("Session cost")).toBeNull();
        expect(within(header).queryByRole("button", { name: "Details" })).toBeNull();
        expect(within(header).queryByLabelText("Timeline")).toBeNull();
        fireEvent.click(await waitFor(() => ui.view.getByRole("button", { name: "Session settings" })));
        const dialog = within(await waitFor(() => within(document.body).getByRole("dialog", { name: "Session settings" })));

        const tree = await waitFor(() => dialog.getByRole("region", { name: "Sub-agents" }));
        await waitFor(() => within(tree).getByText(/Sub-agent: please delegate/));
        expect(within(tree).getByText("Lead").getAttribute("href")).toBe(`#/sessions/${session.id}`);

        const branches = dialog.getByRole("region", { name: "Branches" });
        expect(within(branches).getAllByRole("listitem")).toHaveLength(2);
        expect(within(branches).getByText("regenerate 1")).toBeTruthy();
        // the regenerated timeline is the active one and has one turn, so no summary yet; show the original one
        fireEvent.click(within(branches).getAllByText("Show")[0]!);
        await waitFor(() => expect(within(dialog.getByRole("region", { name: "Branches" })).getAllByRole("button", { name: "Show" })[0]!.hasAttribute("disabled")).toBe(true));

        const usage = await waitFor(() => dialog.getByRole("region", { name: "Usage and context" }));
        await waitFor(() => within(usage).getByText("Used in total"));
        expect(usage.querySelector("[data-quantity=context-now]")?.textContent).toMatch(/[0-9]/);
        expect(usage.querySelector("[data-quantity=cache-hit]")?.textContent).toMatch(/^[0-9]+%$/);
        expect(within(usage).getByText("Turns")).toBeTruthy();
      });

      test("the sub-agent link opens the child session", async () => {
        const connection = demoConnection();
        const { session } = await connection.client.sessions.create({ title: "Lead" });
        await say(connection.client, session.id, "delegate it");
        const ui = open(`#/sessions/${session.id}`, connection);
        fireEvent.click(await waitFor(() => ui.view.getByRole("button", { name: "Session settings" })));
        // the child session is also a row of the sidebar: the link under test is the one in the settings dialog
        const child = await waitFor(() => within(within(document.body).getByRole("dialog")).getByText(/Sub-agent: delegate it/));
        const childId = (await connection.client.sessions.children({ sessionId: session.id })).items[0]!.id;
        expect(child.closest("a")?.getAttribute("href")).toBe(`#/sessions/${childId}?placement=right`);
      });
    });

    describe("models and usage (screen 7)", () => {
      // the chart library is a lazy chunk: its first load (a cold transform of Recharts) is paid here, not inside the first test that draws it
      beforeAll(async () => {
        await import("@agent-harness/app/features/cost/UsageChart");
      }, 120_000);

      test("prices per million tokens, cost of a session and of each turn, and the usage report", async () => {
        const connection = demoConnection();
        const { session } = await connection.client.sessions.create({ title: "Costly", labels: { model: "demo:fast" } });
        await say(connection.client, session.id, "one");
        await say(connection.client, session.id, "two");
        const ui = open("#/models", connection);

        const row = await waitFor(() => within(document.querySelector("main")!).getByText("demo:fast").closest("tr")!);
        expect(row.textContent).toContain("Input $1, Output $5");
        expect(row.textContent).toContain("$0.0035");

        const cost = ui.view.getByRole("region", { name: "Cost of a session" });
        await waitFor(() => within(cost).getByText(/320 tokens over 2 turns/));
        expect(within(cost).getAllByText("$0.0004")).toHaveLength(2);
        expect(within(cost).getByText("$0.0008", { selector: "td" })).toBeTruthy();

        const usage = ui.view.getByRole("region", { name: "Usage report" });
        await waitFor(() => within(usage).getByText("all sessions"));
        await choose(ui.view, within(usage).getByRole("combobox", { name: "Group usage" }), "By agent");
        await waitFor(() => within(usage).getByText("default"));
      });

      test("the usage report is drawn as charts from a chunk loaded on demand, and capabilities are badges", async () => {
        const connection = demoConnection();
        const { session } = await connection.client.sessions.create({});
        await say(connection.client, session.id, "one");
        const ui = open("#/models", connection);
        const usage = await ui.view.findByRole("region", { name: "Usage report" });
        await waitFor(() => expect(usage.querySelectorAll("[data-slot=chart]").length).toBe(2));
        const row = await waitFor(() => ui.view.getByText("demo:careful").closest("tr")!);
        expect(within(row).getByText("tools")).toBeTruthy();
        expect(within(row).getByText("files")).toBeTruthy();
      });
    });

    describe("settings connection", () => {
      test.each([
        ["demo", "Demo", "Demo data (in memory)", true],
        ["browser", "Browser (remote server)", "https://harness.example", false],
        ["tauri", "Desktop engine", "http://127.0.0.1:4455", false],
      ] as const)("%s mode shows its mode and label, Demo data badge %p, and the engine reachable", async (mode, name, label, badge) => {
        const ui = open("#/settings", { ...demoConnection(), mode, label });
        const section = await waitFor(() => ui.view.getByRole("region", { name: "Connection" }));
        expect(section.textContent).toContain(name);
        expect(section.textContent).toContain(label);
        expect(within(section).queryAllByText("Demo data")).toHaveLength(badge ? 1 : 0);
        await waitFor(() => expect(section.querySelector("[data-slot=connection-state]")?.getAttribute("data-state")).toBe("reachable"));
        expect(section.textContent).not.toContain("token");
      });

      test("a failed health check shows the failure and Retry, and Retry recovers", async () => {
        const connection = demoConnection();
        const describeHost = connection.client.config.describe.bind(connection.client.config);
        let failing = true;
        (connection.client.config as { describe: typeof describeHost }).describe = async (params) => {
          if (failing) {
            throw new Error("engine is down");
          }
          return describeHost(params);
        };
        const ui = open("#/settings", connection);
        const section = await waitFor(() => ui.view.getByRole("region", { name: "Connection" }), { timeout: 3000 });
        await waitFor(() => expect(section.querySelector("[data-slot=connection-state]")?.getAttribute("data-state")).toBe("failed"), { timeout: 8000 });
        expect(section.textContent).toContain("engine is down");
        failing = false;
        fireEvent.click(within(section).getByRole("button", { name: "Retry" }));
        await waitFor(() => expect(section.querySelector("[data-slot=connection-state]")?.getAttribute("data-state")).toBe("reachable"), { timeout: 3000 });
        expect(within(section).queryByRole("button", { name: "Retry" })).toBeNull();
      });

      test("Retry gives feedback while the check is in flight: the badge reads checking, with no Retry button", async () => {
        const connection = demoConnection();
        let release: () => void = () => undefined;
        let hanging = false;
        (connection.client.config as { describe: unknown }).describe = async () => {
          if (!hanging) {
            throw new Error("engine is down");
          }
          await new Promise<void>((resolve) => (release = resolve));
          throw new Error("still down");
        };
        const ui = open("#/settings", connection);
        const section = await waitFor(() => ui.view.getByRole("region", { name: "Connection" }), { timeout: 3000 });
        const state = (): string | null | undefined => section.querySelector("[data-slot=connection-state]")?.getAttribute("data-state");
        await waitFor(() => expect(state()).toBe("failed"), { timeout: 8000 });
        hanging = true;
        fireEvent.click(within(section).getByRole("button", { name: "Retry" }));
        await waitFor(() => expect(state()).toBe("checking"));
        expect(within(section).queryByRole("button", { name: "Retry" })).toBeNull();
        release();
      });

      test.each([
        ["demo", "Agent Harness (demo)"],
        ["browser", "Agent Harness"],
      ] as const)("the window title in %s mode is %p", async (mode, title) => {
        document.title = "Agent Harness";
        open("#/settings", { ...demoConnection(), mode });
        await waitFor(() => expect(document.title).toBe(title));
      });
    });

    describe("settings (screen 8)", () => {
      test("a setting is explained layer by layer, and a secret is hidden", async () => {
        const ui = open("#/settings");
        await waitFor(() => ui.view.getByText("Storage"));
        fireEvent.change(await waitFor(() => ui.view.getByLabelText("Setting")), { target: { value: "agent.budget.maxSteps" } });
        fireEvent.click(ui.view.getByRole("button", { name: "Explain" }));
        const explanation = await waitFor(() => ui.view.getByLabelText("Explanation"));
        expect(explanation.textContent).toContain("is 20, from the plugins file");
        expect(explanation.querySelectorAll("[data-applied]")).toHaveLength(2);
        expect(explanation.textContent).toContain("overridden");
      });

      test("an unknown setting is reported", async () => {
        const ui = open("#/settings");
        await waitFor(() => ui.view.getByText("Storage"));
        fireEvent.change(await waitFor(() => ui.view.getByLabelText("Setting")), { target: { value: "no.such" } });
        fireEvent.click(ui.view.getByRole("button", { name: "Explain" }));
        await waitFor(() => expect(within(ui.view.getByRole("region", { name: "Where a setting comes from" })).getByRole("alert").textContent).toContain("No setting no.such"));
      });

      test("an operator sees the doctor on the Host tab, the files and embedding set-up, and experimental parts; session settings save", async () => {
        const ui = open("#/settings");
        await waitFor(() => ui.view.getByRole("region", { name: "Doctor" }));
        fireEvent.click(ui.view.getByRole("tab", { name: "Experimental" }));
        await waitFor(() => expect(ui.view.getByRole("region", { name: "Experimental" }).textContent).toContain("plugin pi is experimental"));
        fireEvent.click(ui.view.getByRole("tab", { name: "Files and embedding" }));
        await waitFor(() => expect(ui.view.getByRole("region", { name: "Files and embedding" }).textContent).toContain("1.0 MB"));
        expect(ui.view.queryByRole("region", { name: "Doctor" })).toBeNull();

        fireEvent.click(ui.view.getByRole("tab", { name: "Sessions" }));
        const editor = await waitFor(() => ui.view.getByLabelText("Settings", { selector: "textarea" }) as HTMLTextAreaElement);
        await waitFor(() => expect(editor.value).toContain("maxOutputTokens"));
        fireEvent.change(editor, { target: { value: "[1]" } });
        expect(ui.view.getByRole("alert").textContent).toContain("JSON object");
        fireEvent.change(editor, { target: { value: JSON.stringify({ agent: { budget: { maxOutputTokens: 1024 } } }) } });
        fireEvent.click(ui.view.getByText("Save settings"));
        await waitFor(() => ui.view.getByText("Saved as version 2."));
      });

      test("for an operator the tabs are Host, Sessions, Prompts, Skills, Agents, MCP servers, Tools, Models, Plugins, Extensions, Folders, Projects, Files and embedding, Experimental", async () => {
        const ui = open("#/settings");
        await waitFor(() => ui.view.getByRole("tab", { name: "Skills" }));
        // the demo plugin's tab comes after the built-in ones, once the host's list has arrived
        await waitFor(() => expect(ui.view.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Host", "Sessions", "Models", "Skills", "Prompts", "Tools", "MCP servers", "Agents", "Projects", "Plugins", "Extensions", "Folders", "Files and embedding", "Webhooks", "Experimental", "Demo plugin"]));
      });

      test("without operator rights the operator sections are not there at all", async () => {
        const ui = open("#/settings", demoConnection({ operator: false }));
        await waitFor(() => ui.view.getByText("Storage"));
        await waitFor(() => ui.view.getByRole("tab", { name: "Experimental" }));
        await waitFor(() => expect(ui.view.getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Host", "Experimental", "Demo plugin"]));
        fireEvent.click(ui.view.getByRole("tab", { name: "Experimental" }));
        await waitFor(() => ui.view.getByText("Options of this app"));
        expect(ui.view.queryByRole("alert")).toBeNull();
      });

      test.each([["doctor", "Doctor"], ["explain", "Where a setting comes from"]])("a link to ?tab=%s lands on the Host tab, which holds that section", async (tab, region) => {
        const ui = open(`#/settings?tab=${tab}`);
        await waitFor(() => ui.view.getByRole("region", { name: region }));
        expect(ui.view.getByRole("tab", { name: "Host" }).getAttribute("aria-selected")).toBe("true");
      });

      test("the Tools tab is a catalogue (its groups aside): title and search, then view and refresh, a row of filters, then the tools with their access", async () => {
        const ui = open("#/settings?tab=tools");
        const region = await waitFor(() => ui.view.getByRole("region", { name: "Tool catalogue" }));
        const toolbar = within(region).getByRole("toolbar", { name: "Tools for the tools" });
        expect([...toolbar.querySelectorAll("input, button")].map((one) => one.getAttribute("aria-label"))).toEqual(["Search tools", "List view", "Grid view", "Refresh tools", null]); // the last is the New group button, which has no aria-label
        expect(within(toolbar).queryByRole("heading")).toBeNull(); // the page's own header names the option
        expect(toolbar.querySelector("[aria-label=\"Add tools\"]")).toBeNull();
        expect(within(region).getByRole("group", { name: "Filters for the tools" })).toBeTruthy();
        const row = await waitFor(() => region.querySelector<HTMLElement>("[data-tool=current_time]")!);
        expect(within(row).getByText("read")).toBeTruthy();
        expect(region.querySelector("[data-tool=bash]")!.textContent).toContain("write");
        fireEvent.change(within(toolbar).getByLabelText("Search tools"), { target: { value: "bash" } });
        await waitFor(() => expect(region.querySelector("[data-tool=current_time]")).toBeNull());
        fireEvent.change(within(toolbar).getByLabelText("Search tools"), { target: { value: "" } });
        fireEvent.click(within(region).getByRole("button", { name: "Read" }));
        await waitFor(() => expect(region.querySelector("[data-tool=bash]")).toBeNull());
        expect(region.querySelector("[data-tool=current_time]")).not.toBeNull();
        fireEvent.click(within(toolbar).getByRole("button", { name: "Grid view" }));
        await waitFor(() => expect(within(region).getAllByRole("list", { name: "Tools grid" }).length).toBeGreaterThan(0));
      });

      test("a long collection adds its next page when the box is scrolled near the bottom", async () => {
        // a layout for the box: 50px per drawn item, 400px tall, scrolled as far as `top` says
        let top = 0;
        const layout = (name: string, value: (box: HTMLElement) => number) => Object.defineProperty(HTMLElement.prototype, name, { configurable: true, get(this: HTMLElement) { return value(this); } });
        layout("scrollHeight", (box) => Number(box.dataset.shown ?? 0) * 50);
        layout("clientHeight", () => 400);
        layout("scrollTop", () => top);
        try {
          const view = render(<ScrollPages items={Array.from({ length: PAGE_SIZE * 2 + 5 }, (_, index) => index)} resetKey="a">{(visible) => <p>{visible.length} drawn</p>}</ScrollPages>);
          const box = view.container.querySelector<HTMLElement>("[data-slot=scroll-pages]")!;
          expect(within(box).getByText(`${PAGE_SIZE} drawn`)).toBeTruthy();
          top = PAGE_SIZE * 50 - 400;
          fireEvent.scroll(box);
          await waitFor(() => within(box).getByText(`${PAGE_SIZE * 2} drawn`));
          // a new search starts again from the first page (the box is back at the top)
          top = 0;
          view.rerender(<ScrollPages items={Array.from({ length: PAGE_SIZE * 2 + 5 }, (_, index) => index)} resetKey="b">{(visible) => <p>{visible.length} drawn</p>}</ScrollPages>);
          await waitFor(() => within(box).getByText(`${PAGE_SIZE} drawn`));
        } finally {
          for (const name of ["scrollHeight", "clientHeight", "scrollTop"]) {
            delete (HTMLElement.prototype as unknown as Record<string, unknown>)[name];
          }
        }
      });

      test("settings is its own page: the sidebar has Back and the options in groups, the page is the option's whole area", async () => {
        const ui = open("#/settings?tab=tools");
        const list = await waitFor(() => ui.view.getByRole("tablist", { name: "Settings" }));
        await waitFor(() => within(list).getByRole("tab", { name: "Folders" }));
        expect(within(list).getAllByRole("tab").map((tab) => tab.textContent)).toEqual(["Host", "Sessions", "Models", "Skills", "Prompts", "Tools", "MCP servers", "Agents", "Projects", "Plugins", "Extensions", "Folders", "Files and embedding", "Webhooks", "Experimental", "Demo plugin"]);
        expect(["General", "Capabilities", "Extensibility", "Data", "This app", "Extensions"].every((group) => list.textContent!.includes(group))).toBe(true);
        // no session list and no icon bar: the page has its own sidebar
        expect(ui.view.queryByLabelText("Search session list")).toBeNull();
        expect(within(list).getByRole("tab", { name: "Tools" }).getAttribute("aria-selected")).toBe("true");
        // the page: the option's title and what it is for, then its content in the panel
        const panel = await ui.view.findByRole("tabpanel");
        expect(panel.getAttribute("aria-labelledby")).toBe("settings-tab-tools");
        expect(ui.view.getByRole("heading", { name: "Tools", level: 2 })).toBeTruthy();
        await waitFor(() => within(panel).getByRole("region", { name: "Tool catalogue" }));
        // choosing an option is the address
        fireEvent.click(within(list).getByRole("tab", { name: "Folders" }));
        await waitFor(() => expect(window.location.hash).toBe("#/settings?tab=folders"));
        await waitFor(() => within(ui.view.getByRole("tabpanel")).getByRole("region", { name: "Folders for the model" }));
        expect(within(list).getByRole("tab", { name: "Folders" }).getAttribute("aria-selected")).toBe("true");
      });

      test("Back leaves the settings for the sessions, and the session sidebar is there again", async () => {
        const ui = open("#/settings");
        const back = await waitFor(() => ui.view.getByRole("link", { name: "Back to sessions" }));
        expect(back.getAttribute("href")).toBe("#/sessions");
        fireEvent.click(back);
        window.location.hash = "#/sessions";
        await waitFor(() => ui.view.getByLabelText("Search session list"));
        expect(ui.view.queryByRole("tablist", { name: "Settings" })).toBeNull();
      });

      test("Back from the settings returns to the session that was open, not the list", async () => {
        const connection = demoConnection();
        const { session } = await connection.client.sessions.create({});
        const ui = open(`#/sessions/${session.id}`, connection);
        // the route resolves the session through the client, then the chat chunk renders: a cold chunk takes longer than the 1 s default under load
        await waitFor(() => ui.view.getByLabelText("Message"));
        window.location.hash = "#/settings?tab=tools";
        const back = await waitFor(() => ui.view.getByRole("link", { name: "Back to sessions" }));
        expect(back.getAttribute("href")).toBe(`#/chats/sessions/${session.id}`);
        fireEvent.click(back);
        await waitFor(() => expect(window.location.hash).toBe(`#/chats/sessions/${session.id}`));
        await waitFor(() => ui.view.getByLabelText("Message"));
      });

      test("the Folders tab lists the folders given to the file tools, adds one by its path, changes its access and removes it", async () => {
        const WORK = "C:\\Work\\notes";
        const ui = open("#/settings?tab=folders");
        const region = await waitFor(() => ui.view.getByRole("region", { name: "Folders for the model" }));
        const row = (): HTMLElement | null => [...region.querySelectorAll<HTMLElement>("[data-folder]")].find((one) => one.dataset["folder"] === WORK) ?? null;
        const toolbar = within(region).getByRole("toolbar", { name: "Tools for the folders" });
        expect([...toolbar.querySelectorAll("input, button")].map((one) => one.getAttribute("aria-label") ?? one.textContent)).toEqual(["Search folders", "List view", "Grid view", "Refresh folders", "Add folder"]);
        expect(within(region).getByRole("group", { name: "Filters for the folders" })).toBeTruthy();
        const demo = await waitFor(() => region.querySelector<HTMLElement>("[data-folder]")!);
        expect(demo.getAttribute("data-access")).toBe("ask");
        // add one by its path (a plain page has no folder dialog), and the refusals of the host are shown
        fireEvent.click(within(region).getByRole("button", { name: "Add folder" }));
        const dialog = await waitFor(() => ui.view.getByRole("dialog", { name: "Add a folder for the model" }));
        expect(within(dialog).queryByRole("button", { name: "Browse" })).toBeNull();
        fireEvent.change(within(dialog).getByLabelText("Folder"), { target: { value: "relative/path" } });
        fireEvent.click(within(dialog).getByRole("button", { name: "Add folder" }));
        await waitFor(() => within(dialog).getByText(/is not an absolute path/));
        fireEvent.change(within(dialog).getByLabelText("Folder"), { target: { value: WORK } });
        fireEvent.change(within(dialog).getByLabelText("What the model may do there"), { target: { value: "full" } });
        fireEvent.click(within(dialog).getByRole("button", { name: "Add folder" }));
        await waitFor(() => expect(row()?.getAttribute("data-access")).toBe("full"));
        // the engine made it a project too, and the row says its kind
        expect(row()!.querySelector("[data-project-kind]")?.getAttribute("data-project-kind")).toBe("folder");
        // change its access, filter by it, remove it
        fireEvent.change(within(row()!).getByLabelText(/^Access of /), { target: { value: "ask" } });
        await waitFor(() => expect(row()?.getAttribute("data-access")).toBe("ask"));
        fireEvent.click(within(region).getByRole("button", { name: "Full" }));
        await waitFor(() => within(region).getByText("No folder matches."));
        fireEvent.click(within(region).getByRole("button", { name: "All" }));
        fireEvent.click(await waitFor(() => within(row()!).getByRole("button", { name: /^Remove / })));
        await waitUntilGone(row);
      });

      test.each(["List view", "Grid view"])("the Folders tab (%s): a click on a folder opens its detail, a click on its Access select does not", async (view) => {
        const ui = open("#/settings?tab=folders");
        const region = await waitFor(() => ui.view.getByRole("region", { name: "Folders for the model" }));
        fireEvent.click(within(region).getByRole("button", { name: view }));
        const row = await waitFor(() => region.querySelector<HTMLElement>("[data-folder]")!);
        const path = row.dataset["folder"]!;
        fireEvent.click(within(row).getByLabelText(/^Access of /));
        expect(ui.view.queryByRole("dialog", { name: path })).toBeNull();
        fireEvent.click(row.querySelector("[data-project-kind]") ?? row);
        const dialog = await waitFor(() => ui.view.getByRole("dialog", { name: path }));
        expect(within(dialog).getByText("Project kind")).toBeTruthy();
        expect(within(dialog).getByText("Access")).toBeTruthy();
      });

      test("the Projects tab creates a project, adds a second repo, shows each repo's kind, branch and remotes, and refuses a repeat", async () => {
        const GIT = String.raw`C:\Work\agent-harness`;
        const PLAIN = String.raw`C:\Work\notes`;
        const ui = open("#/settings?tab=projects");
        const region = await waitFor(() => ui.view.getByRole("region", { name: "Projects" }));
        fireEvent.click(within(region).getByRole("button", { name: "New project" }));
        const dialog = await waitFor(() => ui.view.getByRole("dialog", { name: "New project" }));
        fireEvent.change(within(dialog).getByLabelText("Name"), { target: { value: "Platform" } });
        fireEvent.change(within(dialog).getByLabelText("First repo (optional)"), { target: { value: GIT } });
        fireEvent.click(within(dialog).getByRole("button", { name: "Create project" }));
        const entry = await waitFor(() => {
          const found = region.querySelector<HTMLElement>("[data-project='Platform']");
          expect(found).not.toBeNull();
          return found!;
        });
        expect(entry.getAttribute("data-kind")).toBe("coding");
        // the repos are in the project's detail: a click on a plain cell of its row opens it
        fireEvent.click(entry.querySelector("[data-cell=repos]")!);
        const card = await waitFor(() => ui.view.getByRole("dialog", { name: "Platform" }));
        const row = async (name: string): Promise<HTMLElement> =>
          waitFor(() => {
            const found = card.querySelector<HTMLElement>(`[data-repo='${name}']`);
            expect(found).not.toBeNull();
            return found!;
          });
        // a second repo by its path, a repeat is refused by the host
        fireEvent.change(await waitFor(() => within(card).getByLabelText("Repo folder")), { target: { value: GIT } });
        fireEvent.click(within(card).getByRole("button", { name: "Add repo" }));
        await waitFor(() => within(card).getByText(/holds .* already/));
        fireEvent.change(within(card).getByLabelText("Repo folder"), { target: { value: PLAIN } });
        fireEvent.click(within(card).getByRole("button", { name: "Add repo" }));
        const git = await row("agent-harness");
        const plain = await row("notes");
        expect(git.getAttribute("data-kind")).toBe("git");
        expect(git.querySelector("[data-cell='branch']")!.textContent).toBe("branch main");
        expect(git.querySelector("[data-cell='remotes']")!.textContent).toContain("origin  github.com/demo/agent-harness");
        expect(within(git.querySelector<HTMLElement>("[data-cell='remotes']")!).getByText("GitHub")).toBeTruthy();
        expect(git.querySelector("[data-cell='remotes']")!.textContent).toContain("upstream  git.internal.example/demo/agent-harness");
        expect(plain.getAttribute("data-kind")).toBe("folder");
        expect(plain.querySelector("[data-cell='branch']")!.textContent).toBe("–");
        expect(plain.querySelector("[data-cell='remotes']")!.textContent).toBe("–");
        fireEvent.click(within(plain).getByRole("button", { name: "Remove notes" }));
        await waitUntilGone(() => card.querySelector("[data-repo='notes']"));
      });

      test("without operator rights the Folders tab is not there at all", async () => {
        const ui = open("#/settings?tab=folders", demoConnection({ operator: false }));
        await waitFor(() => ui.view.getByRole("tab", { name: "Experimental" }));
        expect(ui.view.queryByRole("tab", { name: "Folders" })).toBeNull();
      });

      test.each(["List view", "Grid view"])("the Projects tab (%s): a click on a project opens its detail, the Remove button does not; the header is locked", async (view) => {
        const demo = demoConnection();
        await demo.client.projects.create({ name: "Platform", repos: [String.raw`C:\Work\agent-harness`] });
        const ui = open("#/settings?tab=projects", demo);
        const region = await waitFor(() => ui.view.getByRole("region", { name: "Projects" }));
        fireEvent.click(within(region).getByRole("button", { name: view }));
        const entry = await waitFor(() => region.querySelector<HTMLElement>("[data-project='Platform']")!);
        expect(region.querySelector("[data-slot=scroll-pages]")!.className).toContain("[&_[data-slot=table-header]_th]:sticky");
        expect(region.querySelector("table") !== null).toBe(view === "List view");
        expect(region.querySelector("[data-slot=collection-grid]") !== null).toBe(view === "Grid view");
        // the same project in both views, its repos counted
        expect(entry.querySelector("[data-cell=repos]")!.textContent).toContain("1");
        fireEvent.click(within(entry).getByRole("button", { name: "Remove project Platform" }));
        expect(ui.view.queryByRole("dialog", { name: "Platform" })).toBeNull();
        await waitUntilGone(() => region.querySelector("[data-project='Platform']"));
      });

      test.each(["List view", "Grid view"])("the Projects tab (%s): a click on a plain part of a project opens its detail with the repos and their actions", async (view) => {
        const demo = demoConnection();
        await demo.client.projects.create({ name: "Platform", repos: [String.raw`C:\Work\agent-harness`] });
        const ui = open("#/settings?tab=projects", demo);
        const region = await waitFor(() => ui.view.getByRole("region", { name: "Projects" }));
        fireEvent.click(within(region).getByRole("button", { name: view }));
        const entry = await waitFor(() => region.querySelector<HTMLElement>("[data-project='Platform']")!);
        fireEvent.click(entry.querySelector("[data-cell=repos]")!);
        const dialog = await waitFor(() => ui.view.getByRole("dialog", { name: "Platform" }));
        expect(within(dialog).getByText("Root path")).toBeTruthy();
        await waitFor(() => within(dialog).getByRole("button", { name: "Redetect agent-harness" }));
        expect(within(dialog).getByRole("button", { name: "Remove agent-harness" })).toBeTruthy();
      });

      test.each(["List view", "Grid view"])("the Plugins tab (%s): a click on a plugin opens its detail", async (view) => {
        const ui = open("#/settings?tab=plugins");
        const region = await waitFor(() => ui.view.getByRole("region", { name: "Plugin catalogue" }));
        fireEvent.click(within(region).getByRole("button", { name: view }));
        const entry = await waitFor(() => region.querySelector<HTMLElement>("[data-plugin=bedrock]")!);
        expect(region.querySelector("[data-slot=scroll-pages]")!.className).toContain("[&_[data-slot=table-header]_th]:sticky");
        fireEvent.click(entry.querySelector("code")!);
        const dialog = await waitFor(() => ui.view.getByRole("dialog", { name: "bedrock" }));
        for (const label of ["Module", "Version", "Status", "Origin", "Enabled", "Can be disabled", "Registers"]) {
          expect(within(dialog).getByText(label)).toBeTruthy();
        }
      });

      test("the Plugins tab lists each mounted plugin with its status, a failed one in red", async () => {
        const ui = open("#/settings?tab=plugins");
        const region = await waitFor(() => ui.view.getByRole("region", { name: "Plugin catalogue" }));
        const failed = await waitFor(() => region.querySelector<HTMLElement>("[data-plugin=ollama]")!);
        expect(failed.getAttribute("data-status")).toBe("failed");
        expect(within(failed).getByText("failed").className).toContain("destructive");
        expect(region.querySelector("[data-plugin=bedrock]")!.getAttribute("data-status")).toBe("mounted");
        fireEvent.click(within(region).getByRole("button", { name: "Failed" }));
        await waitFor(() => expect(region.querySelector("[data-plugin=bedrock]")).toBeNull());
        expect(region.querySelector("[data-plugin=ollama]")).not.toBeNull();
      });

      test("the Skills tab has the search box, the choice of list or grid and the Add skills button, then the skills in a table", async () => {
        const ui = open("#/settings");
        fireEvent.click(await waitFor(() => ui.view.getByRole("tab", { name: "Skills" })));
        const region = await waitFor(() => ui.view.getByRole("region", { name: "Skills in use" }));
        const toolbar = within(region).getByRole("toolbar", { name: "Tools for the skills" });
        expect([...toolbar.querySelectorAll("input, button")].map((one) => one.getAttribute("aria-label") ?? one.textContent)).toEqual(["Search skills", "List view", "Grid view", "Refresh skills", "Add skills"]);
        const table = within(region).getByRole("table", { name: "Skills list" });
        expect([...table.querySelectorAll("tbody tr")].map((row) => row.getAttribute("data-skill")).sort()).toEqual(["house-style", "pdf-report", "release-notes"]);
        expect(within(table).getAllByText("Mounted by the host")).toHaveLength(3);
      });

      test("a skill can be exported from the Skills tab, as a zip or in the inline form of an agent file", async () => {
        const ui = open("#/settings");
        fireEvent.click(await waitFor(() => ui.view.getByRole("tab", { name: "Skills" })));
        const region = await waitFor(() => ui.view.getByRole("region", { name: "Skills in use" }));
        fireEvent.click(await waitFor(() => within(region).getByRole("button", { name: "Export house-style" })));
        const dialog = await waitFor(() => ui.view.getByRole("dialog", { name: "Export house-style" }));
        await waitFor(() => within(dialog).getByText("house-style.zip is ready to download."));
        fireEvent.click(within(dialog).getByRole("button", { name: "Inline form" }));
        await waitFor(() => expect((within(dialog).getByLabelText("Inline form", { selector: "textarea" }) as HTMLTextAreaElement).value).toContain("name: house-style"));
      });

      test("Add skills opens a modal: it is titled, holds the sources, takes the focus, makes the page behind inert, and Escape closes it", async () => {
        const ui = open("#/settings");
        fireEvent.click(await waitFor(() => ui.view.getByRole("tab", { name: "Skills" })));
        await waitFor(() => ui.view.getByRole("region", { name: "Skills in use" }));
        expect(ui.view.queryByRole("dialog")).toBeNull();
        fireEvent.click(ui.view.getByRole("button", { name: "Add skills" }));
        const dialog = await waitFor(() => ui.view.getByRole("dialog", { name: "Add and manage skills" }));
        expect(within(dialog).getByLabelText("Source")).toBeTruthy();
        expect(dialog.contains(document.activeElement)).toBe(true);
        expect(ui.view.queryByRole("toolbar", { name: "Tools for the skills" })).toBeNull();
        fireEvent.keyDown(document.activeElement ?? dialog, { key: "Escape" });
        await waitUntilGone(() => ui.view.queryByRole("dialog"));
        expect(ui.view.getByRole("toolbar", { name: "Tools for the skills" })).toBeTruthy();
      });

      test("the Skills search narrows the table, the grid shows the same skills as cards, and the choice is remembered", async () => {
        const ui = open("#/settings");
        fireEvent.click(await waitFor(() => ui.view.getByRole("tab", { name: "Skills" })));
        const region = await waitFor(() => ui.view.getByRole("region", { name: "Skills in use" }));
        const rows = (): (string | null)[] => [...region.querySelectorAll("[data-skill]")].map((row) => row.getAttribute("data-skill")).sort();
        fireEvent.change(within(region).getByLabelText("Search skills"), { target: { value: "writing rules" } });
        await waitFor(() => expect(rows()).toEqual(["house-style"]));
        fireEvent.change(within(region).getByLabelText("Search skills"), { target: { value: "zzz" } });
        await waitFor(() => within(region).getByText(/No skill matches/));
        fireEvent.change(within(region).getByLabelText("Search skills"), { target: { value: "" } });
        await waitFor(() => expect(rows()).toHaveLength(3));
        fireEvent.click(within(region).getByRole("button", { name: "Grid view" }));
        await waitFor(() => within(region).getByRole("list", { name: "Skills grid" }));
        expect(within(region).queryByRole("table")).toBeNull();
        expect(rows()).toHaveLength(3);
        cleanup();
        const again = open("#/settings");
        fireEvent.click(await waitFor(() => again.view.getByRole("tab", { name: "Skills" })));
        await waitFor(() => again.view.getByRole("list", { name: "Skills grid" }));
        window.localStorage.clear();
      });

      test("the Skills tab imports a skill repository only after the person trusts what it ships", async () => {
        const ui = open("#/settings");
        fireEvent.click(await waitFor(() => ui.view.getByRole("tab", { name: "Skills" })));
        await waitFor(() => ui.view.getByRole("region", { name: "Skills in use" }));
        expect(ui.view.queryByLabelText("Source")).toBeNull(); // the sources are behind the button
        fireEvent.click(ui.view.getByRole("button", { name: "Add skills" }));
        await choose(ui.view, await waitFor(() => ui.view.getByRole("combobox", { name: "What to add" })), "Repository, folder or zip");
        fireEvent.change(ui.view.getByLabelText("Source"), { target: { value: "acme/hermes-skills" } });
        fireEvent.click(ui.view.getByRole("button", { name: "Review and import" }));
        const question = await waitFor(() => ui.view.getByRole("alertdialog"));
        expect(question.textContent).toContain("3 skills");
        expect(question.textContent).toContain("run.sh");
        expect(ui.view.queryByRole("region", { name: "Skill repositories" })).toBeNull();
        fireEvent.click(within(question).getByRole("button", { name: /I trust it/ }));
        await waitFor(() => ui.view.getByRole("region", { name: "Skill repositories" }));
        // the skills in use sit behind the open dialog: read them as the page has them
        const used = (): string => ui.view.getByRole("region", { name: "Skills in use", hidden: true }).textContent ?? "";
        await waitFor(() => expect(used()).toContain("hermes-skills:deploy"));
      });

      /** The skills dialog open on the repository, folder or zip option, with the two file inputs that choosing a zip or a folder uses. */
      async function openSkillsSources() {
        const ui = open("#/settings");
        fireEvent.click(await waitFor(() => ui.view.getByRole("tab", { name: "Skills" })));
        fireEvent.click(await waitFor(() => ui.view.getByRole("button", { name: "Add skills" })));
        await choose(ui.view, await waitFor(() => ui.view.getByRole("combobox", { name: "What to add" })), "Repository, folder or zip");
        const dialog = await waitFor(() => ui.view.getByRole("dialog", { name: "Add and manage skills" }));
        return {
          ui,
          dialog,
          zipInput: () => within(dialog).getByLabelText("Zip file of skills") as HTMLInputElement,
          folderInput: () => within(dialog).getByLabelText("Folder of skills") as HTMLInputElement,
        };
      }

      const skillMd = (name: string): Uint8Array => new TextEncoder().encode(`---\ndescription: The ${name} skill\n---\nDo ${name}.`);

      test("a zip chosen from this computer is sent, reviewed, and imported only after the person trusts it", async () => {
        const { ui, dialog, zipInput } = await openSkillsSources();
        expect(within(dialog).getByRole("button", { name: "A zip file…" })).toBeTruthy();
        const zip = zipSync({ "team-skills-main/skills/deploy/SKILL.md": skillMd("deploy"), "team-skills-main/skills/deploy/scripts/run.sh": new TextEncoder().encode("echo"), "team-skills-main/skills/notes/SKILL.md": skillMd("notes") });
        fireEvent.change(zipInput(), { target: { files: [new File([new Uint8Array(zip)], "team-skills.zip", { type: "application/zip" })] } });
        const question = await waitFor(() => ui.view.getByRole("alertdialog"));
        expect(question.textContent).toContain("Import team-skills");
        expect(question.textContent).toContain("2 skills");
        expect(question.textContent).toContain("run.sh");
        expect(ui.view.queryByRole("region", { name: "Skill repositories" })).toBeNull();
        fireEvent.click(within(question).getByRole("button", { name: /I trust it/ }));
        await waitFor(() => ui.view.getByRole("region", { name: "Skill repositories" }));
        const imported = within(ui.view.getByRole("region", { name: "Skill repositories" })).getByText("team-skills");
        expect(imported.closest("li")!.textContent).toContain("uploaded team-skills.zip");
        const used = (): string => ui.view.getByRole("region", { name: "Skills in use", hidden: true }).textContent ?? "";
        await waitFor(() => expect(used()).toContain("team-skills:deploy"));
      });

      test("a single .agent.yaml chosen here goes to the agents import, not to the skills", async () => {
        const { ui, zipInput } = await openSkillsSources();
        const yaml = "version: 1\nagent: from-skills-tab\ndescription: Sent here by mistake\ninstructions: Do it.\n";
        fireEvent.change(zipInput(), { target: { files: [new File([yaml], "from-skills-tab.agent.yaml", { type: "application/yaml" })] } });
        const dialog = await waitFor(() => ui.view.getByRole("dialog", { name: "Import an agent" }));
        await waitFor(() => within(dialog).getByRole("region", { name: "Import check" }));
        expect(dialog.textContent).toContain("from-skills-tab");
        expect(ui.view.queryByRole("alertdialog")).toBeNull();
      });

      test("a folder chosen from this computer is zipped here and goes the same way, without its history or packages", async () => {
        const { ui, folderInput } = await openSkillsSources();
        const inFolder = (path: string, bytes: Uint8Array): File => {
          const one = new File([new Uint8Array(bytes)], path.split("/").pop()!);
          Object.defineProperty(one, "webkitRelativePath", { value: path });
          return one;
        };
        fireEvent.change(folderInput(), {
          target: {
            files: [
              inFolder("my-folder/skills/review/SKILL.md", skillMd("review")),
              inFolder("my-folder/skills/ship/SKILL.md", skillMd("ship")),
              inFolder("my-folder/.git/config", new TextEncoder().encode("junk")),
              inFolder("my-folder/node_modules/x/SKILL.md", skillMd("not-a-skill")),
            ],
          },
        });
        const question = await waitFor(() => ui.view.getByRole("alertdialog"));
        expect(question.textContent).toContain("Import my-folder");
        expect(question.textContent).toContain("2 skills");
        fireEvent.click(within(question).getByRole("button", { name: /I trust it/ }));
        await waitFor(() => ui.view.getByRole("region", { name: "Skill repositories" }));
        const used = (): string => ui.view.getByRole("region", { name: "Skills in use", hidden: true }).textContent ?? "";
        await waitFor(() => expect(used()).toContain("my-folder:review"));
        expect(used()).not.toContain("not-a-skill");
      });

      test("a file that is not a zip is turned down in words, and nothing is sent or kept", async () => {
        const connection = demoConnection();
        let sent = 0;
        const original = connection.client.marketplace.upload.bind(connection.client.marketplace);
        connection.client.marketplace.upload = ((...args: Parameters<typeof original>) => (sent += 1, original(...args))) as never;
        window.location.hash = "#/settings";
        const view = render(<App connection={connection} />);
        fireEvent.click(await waitFor(() => view.getByRole("tab", { name: "Skills" })));
        fireEvent.click(await waitFor(() => view.getByRole("button", { name: "Add skills" })));
        await choose(view, await waitFor(() => view.getByRole("combobox", { name: "What to add" })), "Repository, folder or zip");
        const input = await waitFor(() => view.getByLabelText("Zip file of skills") as HTMLInputElement);
        fireEvent.change(input, { target: { files: [new File(["text"], "notes.txt")] } });
        await waitFor(() => view.getByText("Choose a file that ends in .zip, or an agent file (.agent.yaml)."));
        expect(sent).toBe(0);
        expect(view.queryByRole("alertdialog")).toBeNull();
      });

      test("a zip with no skill in it is refused by the engine and said so, and the choosers are only offered for repositories", async () => {
        const { ui, dialog, zipInput } = await openSkillsSources();
        fireEvent.change(zipInput(), { target: { files: [new File([new Uint8Array(zipSync({ "kit/readme.md": new TextEncoder().encode("hi") }))], "kit.zip")] } });
        await waitFor(() => ui.view.getByText(/has no SKILL.md/));
        expect(ui.view.queryByRole("alertdialog")).toBeNull();
        await choose(ui.view, within(dialog).getByRole("combobox", { name: "What to add" }), "Marketplace");
        expect(within(dialog).queryByRole("button", { name: "A zip file…" })).toBeNull();
        expect(within(dialog).queryByRole("button", { name: "A folder…" })).toBeNull();
      });

      test("a plugin of a marketplace is installed after the question, can be turned off, and is uninstalled after another", async () => {
        const ui = open("#/settings");
        fireEvent.click(await waitFor(() => ui.view.getByRole("tab", { name: "Skills" })));
        fireEvent.click(await waitFor(() => ui.view.getByRole("button", { name: "Add skills" })));
        fireEvent.change(await waitFor(() => ui.view.getByLabelText("Source")), { target: { value: "acme/market" } });
        fireEvent.click(ui.view.getByRole("button", { name: "Add marketplace" }));
        fireEvent.click(await waitFor(() => ui.view.getByRole("button", { name: "Install writing-kit@market" })));
        fireEvent.click(within(await waitFor(() => ui.view.getByRole("alertdialog"))).getByRole("button", { name: /I trust it/ }));
        const used = (): string => ui.view.getByRole("region", { name: "Skills in use", hidden: true }).textContent ?? "";
        await waitFor(() => expect(used()).toContain("writing-kit:edit-prose"));
        fireEvent.click(ui.view.getByRole("switch", { name: "Use writing-kit@market (user)" }));
        await waitFor(() => expect(used()).not.toContain("writing-kit:edit-prose"));
        fireEvent.click(ui.view.getByRole("button", { name: "Uninstall writing-kit@market" }));
        fireEvent.click(within(await waitFor(() => ui.view.getByRole("alertdialog"))).getByRole("button", { name: "Remove" }));
        await waitUntilGone(() => ui.view.queryByRole("region", { name: "Installed plugins" }));
      });

      test("an option of the app changes the chat: no trace link when it is off", async () => {
        const connection = demoConnection();
        const { session } = await connection.client.sessions.create({});
        await say(connection.client, session.id, "hello");
        const ui = open("#/settings", connection);
        fireEvent.click(await waitFor(() => ui.view.getByRole("tab", { name: "Experimental" })));
        await waitFor(() => ui.view.getByText("Trace links on turns"));
        fireEvent.click(ui.view.getByRole("switch", { name: /Trace links on turns/ }));
        window.location.hash = `#/sessions/${session.id}`;
        const options = await waitFor(() => ui.view.getAllByRole("button", { name: "Message options" }));
        fireEvent.click(options[1]!);
        await waitFor(() => ui.view.getByText("Copy turn id"));
        expect(ui.view.queryByText("Open trace")).toBeNull();
        expect(ui.view.queryByText("Download trace (JSON lines)")).toBeNull();
      });
    });

    describe("traces (screen 9)", () => {
      test("a turn opens its trace from the chat: spans, who served each step, cost, lines", async () => {
        const connection = demoConnection();
        const { session } = await connection.client.sessions.create({});
        await say(connection.client, session.id, "use the tool please");
        const ui = open(`#/sessions/${session.id}`, connection);
        fireEvent.click((await waitFor(() => ui.view.getAllByRole("button", { name: "Message options" })))[1]!);
        fireEvent.click(await waitFor(() => ui.view.getByText("Open trace")));

        await waitFor(() => ui.view.getByRole("region", { name: "Spans" }));
        await waitFor(() => ui.view.getByText(/Attempt 1: \d+ events/));
        const steps = ui.view.getByRole("region", { name: "Steps" });
        await waitFor(() => within(steps).getByText("Tool call: lookup"));
        expect(steps.textContent).toContain("served by plugin-tools@demo");
        expect(steps.textContent).toContain("$0.0004");
        expect(within(ui.view.getByRole("region", { name: "Trace lines" })).getByText("model.generated")).toBeTruthy();
        expect(ui.view.getByText(/final_answer, cost \$0.0004/)).toBeTruthy();
      });

      test("text from a model and a tool in a trace is shown as text", async () => {
        const connection = demoConnection();
        const { session } = await connection.client.sessions.create({});
        const turnId = await say(connection.client, session.id, `use the tool ${HOSTILE}`);
        const ui = open(`#/traces/${session.id}/${turnId}`, connection);
        await waitFor(() => within(ui.view.getByRole("region", { name: "Steps" })).getByText("Model response"));
        await waitFor(() => within(ui.view.getByRole("region", { name: "Trace lines" })).getByText("turn.persisted"));
        expectInert(ui.view.container);
        expect(ui.view.getByRole("region", { name: "Steps" }).textContent).toContain("<script>window.pwned=1</script>");
      });

      test("a turn that does not exist is an error, not a blank page", async () => {
        const connection = demoConnection();
        const { session } = await connection.client.sessions.create({});
        const ui = open(`#/traces/${session.id}/nope`, connection);
        await waitFor(() => expect(ui.view.getAllByRole("alert").length).toBeGreaterThan(0));
      });
    });
  });
}
