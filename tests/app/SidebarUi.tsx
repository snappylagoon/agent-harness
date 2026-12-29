import { SessionActivity } from "@agent-harness/protocol";
import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { resetFlags, setFlag } from "@agent-harness/app/features/settings/Flags";
import { resetStatusLabels } from "@agent-harness/app/features/sidebar/StatusLabels";
import { ProbeCounter, resizeProbe } from "@agent-harness/app/lib/ResizeProbe";
import { routes } from "@agent-harness/app/routes";

import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";


const demoConnection = (): Connection => {
  const demo = createDemoBackend({ validate: true });
  return { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
};

const open = (hash: string, connection = demoConnection()) => {
  window.location.hash = hash;
  return { view: render(<App connection={connection} />), connection };
};

const nextFrame = (): Promise<void> => new Promise((resolve) => requestAnimationFrame(() => resolve()));
const pause = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

async function seed(): Promise<{ connection: Connection; ids: Record<string, string> }> {
  const connection = demoConnection();
  const ids: Record<string, string> = {};
  for (const [title, labels] of [["Alpha", { model: "demo:fast" }], ["Beta", {}], ["Waiting one", {}]] as const) {
    ids[title] = (await connection.client.sessions.create({ title, labels })).session.id;
    await pause(5);
  }
  await connection.client.turns.start({ sessionId: ids["Waiting one"]!, message: "approve it" });
  await waitFor(async () => expect((await connection.client.approvals.waiting({})).items).toHaveLength(1));
  return { connection, ids };
}

const sidebar = (): HTMLElement => document.querySelector<HTMLElement>("[data-slot=sidebar]")!;
const titles = (list: HTMLElement): string[] => within(list).getAllByRole("link").map((link) => link.querySelector("[data-slot=fade-text]")!.textContent ?? "");

export function sidebarTests(): void {
  beforeEach(() => {
    window.location.hash = "";
  });
  afterEach(() => cleanup());

  const openSettings = async () => {
    fireEvent.click(await within(document.body).findByRole("button", { name: "Settings" }));
    fireEvent.click(await within(document.body).findByRole("menuitem", { name: "Settings" }));
  };

  describe("shell navigation", () => {
    const navigation = () => document.querySelector<HTMLElement>("[data-slot=shell-navigation]")!;
    const handle = () => document.querySelector<HTMLElement>("[data-slot=shell-navigation-resize]")!;
    beforeEach(() => window.localStorage.clear());

    test("header, content and bottom footer keep the navigation order on settings", async () => {
      open("#/settings");
      await waitFor(() => navigation());
      const names = (scope: Element) => [...scope.querySelectorAll("a,button")].map((node) => node.getAttribute("aria-label"));
      expect(names(navigation().querySelector("header")!)).toEqual(["Home"]);
      expect(names(navigation().children[1]!)).toEqual(["New session", "Chats", "Projects"]);
      expect(names(navigation().querySelector("footer")!)).toEqual(["Notifications", "Settings"]);
      expect(within(navigation()).getByLabelText("Home").getAttribute("href")).toBe("#/chats");
      expect(within(navigation()).getByLabelText("Settings").getAttribute("aria-current")).toBe("page");
      expect(navigation().style.width).toBe("40px");
      expect([handle().getAttribute("role"), handle().getAttribute("aria-orientation"), handle().getAttribute("aria-valuemin"), handle().getAttribute("aria-valuemax"), handle().tabIndex]).toEqual(["separator", "vertical", "40", "160", 0]);
    });

    test.each(["Chats", "Projects"])("%s leaves settings and selects the real sidebar segment", async (name) => {
      open("#/settings");
      fireEvent.click(await within(document.body).findByRole("button", { name }));
      if (name === "Chats") await waitFor(() => within(sidebar()).getByLabelText("Search session list"));
      await waitFor(() => expect(within(navigation()).getByRole("button", { name }).getAttribute("aria-pressed")).toBe("true"));
      expect(window.location.hash.startsWith(`#/${name.toLowerCase()}`)).toBe(true);
      expect(within(sidebar()).queryByLabelText("Search session list") !== null).toBe(name === "Chats");
    });

    test("expansion removes tooltip triggers, including focus, and leaves content sidebar width alone", async () => {
      open("#/models");
      const home = await within(document.body).findByLabelText("Home");
      fireEvent.focus(home);
      await waitFor(() => expect(document.body.querySelectorAll("[data-slot=tooltip-content]").length).toBe(1));
      fireEvent.keyDown(handle(), { key: "ArrowRight" });
      expect(navigation().style.width).toBe("160px");
      expect(navigation().querySelector("[data-new-session]")!.textContent).toBe("");
      await waitUntilGone(() => document.body.querySelector("[data-slot=tooltip-content]"));
      for (const control of navigation().querySelectorAll("a,button")) {
        fireEvent.focus(control);
        fireEvent.pointerEnter(control, { pointerType: "mouse" });
      }
      expect(navigation().querySelector("[data-slot=tooltip-trigger]")).toBeNull();
      expect(within(navigation()).getByText("Notifications")).toBeTruthy();
      expect(document.querySelector<HTMLElement>("[data-slot=sidebar-wrapper]")!.style.getPropertyValue("--sidebar-width")).toBe("256px");
    });

    test("double click restores compact labels and tooltips", async () => {
      window.localStorage.setItem("agent-harness-shell-navigation-width", "160");
      open("#/models");
      await waitFor(() => handle());
      fireEvent.doubleClick(handle());
      expect(navigation().style.width).toBe("40px");
      expect(navigation().querySelector("[data-slot=tooltip-trigger]")).toBeTruthy();
      expect(within(navigation()).queryByText("Notifications")).toBeNull();
      fireEvent.focus(within(navigation()).getByLabelText("Home"));
      await waitFor(() => expect(document.body.querySelector("[data-slot=tooltip-content]")?.textContent).toBe("Home"));
    });

    test.each([40, 160].flatMap((start) => [
      [start, "ArrowRight", "160"], [start, "ArrowLeft", "40"], [start, "Home", "40"], [start, "End", "160"],
    ] as const))("from %s, %s selects %s", async (start, key, width) => {
      window.localStorage.setItem("agent-harness-shell-navigation-width", String(start));
      open("#/models");
      await waitFor(() => handle());
      fireEvent.keyDown(handle(), { key });
      expect(handle().getAttribute("aria-valuenow")).toBe(width);
      expect(handle().getAttribute("aria-valuetext")).toBe(width === "160" ? "Labels shown, 160 pixels" : "Icons only, 40 pixels");
    });

    test.each([40, 160])("pointer candidates from %s snap at the threshold and saturate", async (start) => {
      window.localStorage.setItem("agent-harness-shell-navigation-width", String(start));
      window.localStorage.setItem("agent-harness-sidebar-width", "330");
      open("#/models");
      await waitFor(() => handle());
      fireEvent.pointerDown(handle(), { clientX: start, button: 0, pointerId: 1 });
      for (const [clientX, width] of [[99, "40"], [100, "160"], [999, "160"], [-100, "40"]] as const) {
        fireEvent.pointerMove(handle(), { clientX, pointerId: 1 });
        await nextFrame();
        await waitFor(() => expect(handle().getAttribute("aria-valuenow")).toBe(width));
      }
      fireEvent.pointerUp(handle(), { pointerId: 1 });
      expect(window.localStorage.getItem("agent-harness-sidebar-width")).toBe("330");
      expect(document.querySelector<HTMLElement>("[data-slot=sidebar-wrapper]")!.style.getPropertyValue("--sidebar-width")).toBe("330px");
    });

    test.each([40, 160])("pointer cancellation restores the pre-drag state %s and its persistence", async (start) => {
      window.localStorage.setItem("agent-harness-shell-navigation-width", String(start));
      open("#/models");
      await waitFor(() => handle());
      fireEvent.pointerDown(handle(), { clientX: start, button: 0, pointerId: 1 });
      fireEvent.pointerMove(handle(), { clientX: start === 40 ? 160 : 40, pointerId: 1 });
      await nextFrame();
      await waitFor(() => expect(handle().getAttribute("aria-valuenow")).toBe(String(start === 40 ? 160 : 40)));
      fireEvent.pointerCancel(handle(), { pointerId: 1 });
      await waitFor(() => expect(handle().getAttribute("aria-valuenow")).toBe(String(start)));
      cleanup();
      open("#/models");
      expect(handle().getAttribute("aria-valuenow")).toBe(String(start));
    });

    test("a mobile segment opens the sheet with one compact rail and same-route Home closes it", async () => {
      const previousWidth = window.innerWidth;
      window.innerWidth = 390;
      try {
        window.localStorage.setItem("agent-harness-shell-navigation-width", "200");
        open("#/sessions");
        fireEvent.click(await within(document.body).findByRole("button", { name: "Projects" }));
        const sheet = await within(document.body).findByRole("dialog", { name: "Sidebar" });
        expect(document.querySelectorAll("[data-slot=shell-navigation]")).toHaveLength(1);
        expect(within(sheet).getByRole("navigation", { name: "Shell" }).style.width).toBe("40px");
        expect(document.querySelector("[data-slot=shell-navigation-resize]")).toBeNull();
        fireEvent.click(within(sheet).getByLabelText("Home"));
        await waitUntilGone(() => document.querySelector("[role=dialog]"));
      } finally { window.innerWidth = previousWidth; }
    });
  });

  describe("sidebar", () => {
    test("the list is one flat list with the session needing approval first, and no Settled group", async () => {
      const { connection } = await seed();
      open("#/models", connection);
      const list = await waitFor(() => within(sidebar()).getByRole("list", { name: "Sessions" }));
      expect(titles(list)).toEqual(["Waiting one", "Beta", "Alpha"]);
      expect(within(list).getAllByText("Needs approval")).toHaveLength(1);
      await waitFor(() => expect(list.querySelectorAll('[title="demo:fast"] [data-ai-mark]')).toHaveLength(3));
      expect(within(sidebar()).queryByText("demo:fast")).toBeNull();
      expect(within(sidebar()).queryByText("Settled")).toBeNull();
    });

    test("only a user request promotes a session after a metadata update", async () => {
      const { connection, ids } = await seed();
      await connection.client.sessions.update({ sessionId: ids["Alpha"]!, title: "Renamed" });
      open("#/models", connection);
      const list = await waitFor(() => within(sidebar()).getByRole("list", { name: "Sessions" }));
      await waitFor(() => expect(titles(list)).toEqual(["Waiting one", "Beta", "Renamed"]));
      await connection.client.turns.start({ sessionId: ids["Alpha"]!, message: "hello" });
      await waitFor(() => expect(titles(list)).toEqual(["Waiting one", "Renamed", "Beta"]));
    });

    test("showing attention labels preserves user request order", async () => {
      const { connection, ids } = await seed();
      await connection.client.turns.start({ sessionId: ids["Alpha"]!, message: "hello" });
      await waitFor(async () => expect((await connection.client.sessions.attention({})).items.find((item) => item.sessionId === ids["Alpha"])?.tier).toBe("recently_done"));
      await pause(5);
      await connection.client.sessions.create({ title: "Gamma" });
      try {
        open("#/models", connection);
        const list = await waitFor(() => within(sidebar()).getByRole("list", { name: "Sessions" }));
        await waitFor(() => expect(titles(list)).toEqual(["Waiting one", "Gamma", "Alpha", "Beta"]));
        fireEvent.click(within(sidebar()).getByRole("button", { name: "Search filters" }));
        const toggle = await within(document.body).findByRole("checkbox", { name: "Show status labels" });
        expect(toggle.getAttribute("aria-checked")).toBe("false");
        expect(list.querySelector("[data-attention-tier]")).toBeNull();
        fireEvent.click(toggle);
        expect(toggle.getAttribute("aria-checked")).toBe("true");
        await waitFor(() => expect(list.querySelectorAll("[data-attention-tier]").length).toBeGreaterThan(0));
        await waitFor(() => expect(titles(list)).toEqual(["Waiting one", "Gamma", "Alpha", "Beta"]));
      } finally {
        resetStatusLabels();
      }
    });

    test("a working session shows a spinner and a done unchecked session shows a dot until opened", async () => {
      const { connection, ids } = await seed();
      await connection.client.turns.start({ sessionId: ids["Alpha"]!, message: "hello" });
      await waitFor(async () => expect((await connection.client.sessions.attention({})).items.find((item) => item.sessionId === ids["Alpha"])?.tier).toBe("recently_done"));
      const baseAttention = connection.client.sessions.attention.bind(connection.client.sessions);
      connection.client.sessions.activity = async () => ({ items: [{ sessionId: ids["Beta"]!, projectId: null, activity: SessionActivity.Turn }] });
      open("#/models", connection);
      const list = await waitFor(() => within(sidebar()).getByRole("list", { name: "Sessions" }));
      const alphaLink = () => within(list).getByText("Alpha").closest("a")!;
      const betaLink = () => within(list).getByText("Beta").closest("a")!;
      const alphaRow = () => alphaLink().closest("li")!;
      const betaRow = () => betaLink().closest("li")!;
      await waitFor(() => expect(betaRow().querySelector("[data-slot=session-working]")).not.toBeNull());
      expect(alphaRow().querySelector("[data-attention-dot=done_unseen]")).not.toBeNull();
      fireEvent.click(alphaLink());
      await waitFor(() => expect(alphaLink().getAttribute("aria-current")).toBe("page"));
      await waitFor(async () => expect((await baseAttention({})).items.find((item) => item.sessionId === ids["Alpha"])?.tier).toBe("idle"));
      fireEvent.click(betaLink());
      await waitFor(() => expect(betaLink().getAttribute("aria-current")).toBe("page"));
      await waitUntilGone(() => alphaRow().querySelector("[data-attention-dot=done_unseen]"));
      expect(betaRow().querySelector("[data-slot=session-working]")).not.toBeNull();
    });

    test("with the dock on a waiting ask shows a dot on its row and the Needs you list, and the title counts it", async () => {
      setFlag("dockEnabled", true);
      try {
        const { connection } = await seed();
        open("#/models", connection);
        const list = await waitFor(() => within(sidebar()).getByRole("list", { name: "Sessions" }));
        await waitFor(() => expect(list.querySelectorAll("[data-attention-dot=needs_you]")).toHaveLength(1));
        const needsYou = within(sidebar()).getByRole("region", { name: "Needs you" });
        expect(needsYou.querySelectorAll("[data-needs-you-session]")).toHaveLength(1);
        await waitFor(() => expect(document.title.startsWith("(1) ")).toBe(true));
      } finally {
        resetFlags();
      }
    });

    test("typing in Search filters the list", async () => {
      const { connection } = await seed();
      open("#/models", connection);
      await waitFor(() => within(sidebar()).getByText("Beta"));
      fireEvent.change(within(sidebar()).getByLabelText("Search session list"), { target: { value: "demo:fast" } });
      await waitUntilGone(() => within(sidebar()).queryByText("Beta"));
      expect(within(sidebar()).getByText("Alpha")).toBeTruthy();
      fireEvent.change(within(sidebar()).getByLabelText("Search session list"), { target: { value: "zzz" } });
      await waitFor(() => within(sidebar()).getByText("No session matches."));
    });

    test("a session opens its chat and is marked as the current one", async () => {
      const { connection, ids } = await seed();
      open("#/models", connection);
      const link = await waitFor(() => within(sidebar()).getByText("Beta").closest("a")!);
      expect(link.getAttribute("href")).toBe(`#/sessions/${ids["Beta"]}`);
      fireEvent.click(link);
      await waitFor(() => expect(window.location.hash).toBe(`#/chats/sessions/${ids["Beta"]}`));
      await waitFor(() => expect(within(sidebar()).getByText("Beta").closest("a")!.getAttribute("aria-current")).toBe("page"));
    });

    test("the New chat button opens the landing with its composer", async () => {
      const ui = open("#/models");
      fireEvent.click(await within(document.body).findByLabelText("New session"));
      await waitFor(() => ui.view.getByLabelText("Message"));
      await waitFor(() => expect(window.location.hash).toBe("#/chats/new"));
    });

    test("with no session the list says so", async () => {
      open("#/models");
      await waitFor(() => within(sidebar()).getByText("No sessions yet."));
    });

    test("under 768 px the menu button opens the sidebar as a sheet that stays open, and choosing a place closes it", async () => {
      const width = window.innerWidth;
      window.innerWidth = 600;
      try {
        const ui = open("#/models");
        fireEvent.click(await ui.view.findByLabelText("Toggle sidebar"));
        const sheet = await waitFor(() => within(document.body).getByRole("dialog"));
        await new Promise((resolve) => setTimeout(resolve, 100));
        expect(within(sheet).getByLabelText("Search session list")).toBeTruthy();
        await openSettings();
        await waitUntilGone(() => document.body.querySelector("[role=dialog]"));
      } finally {
        window.innerWidth = width;
      }
    });

    test.each(["Home", "Chats", "Projects", "Notifications", "Settings"])("the %s button has its tooltip", async (label) => {
      open("#/models");
      const button = await within(document.body).findByLabelText(label);
      fireEvent.focus(button);
      fireEvent.mouseEnter(button);
      fireEvent.pointerEnter(button);
      await waitFor(() => expect(within(document.body).getAllByText(label, { selector: "[data-slot=tooltip-content]" })).toHaveLength(1));
    });
  });

  describe("sidebar bar", () => {
    const hover = (element: Element): void => {
      fireEvent.pointerEnter(element, { pointerType: "mouse" });
      fireEvent.mouseEnter(element);
      fireEvent.pointerMove(element, { pointerType: "mouse" });
      fireEvent.mouseMove(element);
    };
    const tooltips = (): string[] => [...document.body.querySelectorAll("[data-slot=tooltip-content]")].map((node) => node.textContent ?? "");

    test("the sidebar starts with search and ends with Usage, with no navigation button row", async () => {
      open("#/chats");
      await within(sidebar()).findByLabelText("Search session list");
      expect(sidebar().querySelectorAll("[data-slot=sidebar-header]")).toHaveLength(1);
      expect(sidebar().querySelector("[data-new-session]")).toBeNull();
      expect(sidebar().querySelector("[data-slot=sidebar-footer]:last-child")?.textContent).not.toContain("Theme");
    });

    test("the gear opens all navigation choices without leaving the current screen", async () => {
      open("#/models");
      fireEvent.click(await within(document.body).findByRole("button", { name: "Settings" }));
      const menu = await within(document.body).findByRole("menu", { name: "Main" });
      expect(window.location.hash).toBe("#/models");
      expect(within(menu).getAllByRole("menuitem").map((item) => item.textContent)).toEqual(["Settings", "Attachments", "Search", "Memory", "Demo docs", "Demo panel", "Models and usage", "Theme"]);
      fireEvent.click(within(menu).getByRole("menuitem", { name: "Memory" }));
      await waitFor(() => expect(window.location.hash).toBe("#/memory"));
    });

    test.each(["demo", "browser"] as const)("in %s mode the sidebar shows no connection or demo text", async (mode) => {
      open("#/models", { ...demoConnection(), mode });
      await within(document.body).findByLabelText("Settings");
      expect(within(sidebar()).queryAllByText("Demo data")).toHaveLength(0);
    });

    test("a tooltip showing, a neighbour's opens at once (no open delay)", async () => {
      open("#/models");
      const first = await within(document.body).findByLabelText("Settings");
      hover(first);
      await waitFor(() => expect(tooltips()).toEqual(["Settings"]));
      fireEvent.pointerLeave(first, { pointerType: "mouse" });
      fireEvent.mouseLeave(first);
      hover(within(document.body).getByLabelText("Home"));
      await waitFor(() => expect(tooltips()).toContain("Home"), { timeout: 150 });
    });
  });

  describe("sidebar resize", () => {
    const rail = (): HTMLElement => document.querySelector<HTMLElement>("[data-slot=sidebar-rail]")!;
    const gapInlineWidth = (): string => document.querySelector<HTMLElement>("[data-slot=sidebar-gap]")!.style.width;
    const containerInlineWidth = (): string => document.querySelector<HTMLElement>("[data-slot=sidebar-container]")!.style.width;
    const wrapperWidth = (): string => document.querySelector<HTMLElement>("[data-slot=sidebar-wrapper]")!.style.getPropertyValue("--sidebar-width");
    beforeEach(() => window.localStorage.clear());

    test("the handle is a focusable vertical separator with the width and its bounds", async () => {
      open("#/models");
      await waitFor(() => rail());
      expect(rail().getAttribute("role")).toBe("separator");
      expect(rail().getAttribute("aria-orientation")).toBe("vertical");
      expect(rail().tabIndex).toBe(0);
      expect([rail().getAttribute("aria-valuenow"), rail().getAttribute("aria-valuemin"), rail().getAttribute("aria-valuemax")]).toEqual(["256", "232", "480"]);
    });

    test("dragging changes the width within the bounds and keeps it", async () => {
      open("#/models");
      await waitFor(() => rail());
      fireEvent.pointerDown(rail(), { clientX: 256, button: 0, pointerId: 1 });
      fireEvent.pointerMove(rail(), { clientX: 320, pointerId: 1 });
      await nextFrame();
      expect([gapInlineWidth(), containerInlineWidth(), wrapperWidth()]).toEqual(["320px", "320px", "256px"]);
      expect(document.querySelector("[data-slot=sidebar-wrapper]")!.hasAttribute("data-resizing")).toBe(true);
      fireEvent.pointerMove(rail(), { clientX: 2000, pointerId: 1 });
      await nextFrame();
      expect(gapInlineWidth()).toBe("480px");
      expect(window.localStorage.getItem("agent-harness-sidebar-width")).toBeNull();
      fireEvent.pointerMove(rail(), { clientX: 330, pointerId: 1 });
      fireEvent.pointerUp(rail(), { clientX: 330, pointerId: 1 });
      await waitFor(() => expect(rail().getAttribute("aria-valuenow")).toBe("330"));
      expect(window.localStorage.getItem("agent-harness-sidebar-width")).toBe("330");
      await waitUntilGone(() => document.querySelector("[data-resizing]"));
      expect([gapInlineWidth(), containerInlineWidth(), wrapperWidth()]).toEqual(["", "", "330px"]);
    });

    test.each([
      ["Escape-like cancel", () => fireEvent.pointerCancel(rail(), { pointerId: 1 })],
      ["lost capture", () => fireEvent.lostPointerCapture(rail(), { pointerId: 1 })],
    ] as const)("%s puts the start width back and leaves no data-resizing", async (_name, end) => {
      open("#/models");
      await waitFor(() => rail());
      fireEvent.pointerDown(rail(), { clientX: 256, button: 0, pointerId: 1 });
      fireEvent.pointerMove(rail(), { clientX: 400, pointerId: 1 });
      await nextFrame();
      end();
      await waitUntilGone(() => document.querySelector("[data-resizing]"));
      expect([wrapperWidth(), gapInlineWidth(), containerInlineWidth()]).toEqual(["256px", "", ""]);
      expect(window.localStorage.getItem("agent-harness-sidebar-width")).toBeNull();
    });

    test("moves in one frame write the width once, render no sidebar, and commit once at release", async () => {
      open("#/models");
      await waitFor(() => rail());
      try {
        resizeProbe.arm();
        fireEvent.pointerDown(rail(), { clientX: 256, button: 0, pointerId: 1 });
        for (const x of [260, 270, 280, 290, 300, 310]) fireEvent.pointerMove(rail(), { clientX: x, pointerId: 1 });
        expect(gapInlineWidth()).toBe("");
        await nextFrame();
        expect(gapInlineWidth()).toBe("310px");
        const counters = resizeProbe.disarm().counters;
        expect(counters[ProbeCounter.SidebarRender] ?? 0).toBe(0);
        expect(window.localStorage.getItem("agent-harness-sidebar-width")).toBeNull();
        fireEvent.pointerUp(rail(), { clientX: 310, pointerId: 1 });
        expect(window.localStorage.getItem("agent-harness-sidebar-width")).toBe("310");
        expect(wrapperWidth()).toBe("310px");
      } finally {
        resizeProbe.disarm();
      }
    });

    test("a stored width is the width at start, and a double click restores the default", async () => {
      window.localStorage.setItem("agent-harness-sidebar-width", "300");
      open("#/models");
      await waitFor(() => expect(wrapperWidth()).toBe("300px"));
      fireEvent.doubleClick(rail());
      await waitFor(() => expect(wrapperWidth()).toBe("256px"));
      expect(window.localStorage.getItem("agent-harness-sidebar-width")).toBeNull();
    });

    test.each([
      ["ArrowRight", "272"],
      ["ArrowLeft", "240"],
      ["Home", "232"],
      ["End", "480"],
    ] as const)("%s sets the width to %s", async (key, width) => {
      open("#/models");
      await waitFor(() => rail());
      fireEvent.keyDown(rail(), { key });
      await waitFor(() => expect(rail().getAttribute("aria-valuenow")).toBe(width));
      expect(wrapperWidth()).toBe(`${width}px`);
    });

    test("under 768 px the sheet has no handle", async () => {
      const width = window.innerWidth;
      window.innerWidth = 600;
      try {
        const ui = open("#/models");
        fireEvent.click(await ui.view.findByLabelText("Toggle sidebar"));
        await waitFor(() => within(document.body).getByRole("dialog"));
        expect(rail()).toBeNull();
      } finally {
        window.innerWidth = width;
      }
    });
  });

  describe("screen skeleton", () => {
    const Never = (): never => {
      throw new Promise(() => undefined);
    };
    const suspended = routes.map((route) => ({ ...route, element: () => <Never /> }));
    const paths = (path: string, ids: { project: string; chat: string; projectChat: string }): string => path.replace(/:projectId/g, ids.project).replace(/:sessionId/g, path.includes("/projects/") ? ids.projectChat : ids.chat);

    test.each(routes.filter((route) => route.id !== "sessions-all" && route.id !== "chat") .map((route) => [route.id, route.fullBleed === true, route.path] as const))("the %s route (full bleed: %p) has the page gutters around its skeleton, once", async (_id, _fullBleed, path) => {
      const connection = demoConnection();
      const { client } = connection;
      const project = (await client.projects.create({ name: "Gutters" })).id;
      const ids = { project, chat: (await client.sessions.create({ title: "Chat" })).session.id, projectChat: (await client.sessions.create({ title: "Project chat", project })).session.id };
      window.location.hash = `#${paths(path, ids)}`;
      const view = render(<App connection={connection} table={suspended} />);
      const skeleton = await view.findByRole("status", { name: "Loading" });
      const padded: Element[] = [];
      for (let node: Element | null = skeleton; node !== null && node !== view.container; node = node.parentElement) {
        if (/(^| )px-4( |$)/.test(node.className) && /sm:px-6/.test(node.className) && /lg:px-8/.test(node.className)) {
          padded.push(node);
        }
      }
      expect(padded).toHaveLength(1);
    });
  });

  describe("row context menu and rows", () => {
    const rowOf = (title: string): HTMLElement => within(sidebar()).getByText(title).closest("li")!;
    const menuItems = async (): Promise<string[]> => (await waitFor(() => within(document.body).getAllByRole("menuitem"))).map((item) => item.textContent ?? "");

    test("a row is its title, then the model icon (with tooltip) and the time: no avatar or full model name", async () => {
      const { connection } = await seed();
      open("#/models", connection);
      const link = await waitFor(() => within(sidebar()).getByText("Alpha").closest("a")!);
      const item = link.parentElement!;
      expect(item.children).toHaveLength(2);
      const markTrigger = item.children[1]!.querySelector<HTMLElement>('[aria-label="demo:fast"]')!;
      expect(markTrigger).not.toBeNull();
      expect(markTrigger.getAttribute("data-slot")).toBe("tooltip-trigger");
      expect(markTrigger.querySelector("[data-ai-mark]")).not.toBeNull();
      expect(item.children[1]!.textContent).not.toContain("demo:fast");
      expect(item.querySelector("time")).not.toBeNull();
      fireEvent.pointerEnter(markTrigger, { pointerType: "mouse" });
      fireEvent.mouseEnter(markTrigger);
      fireEvent.pointerMove(markTrigger, { pointerType: "mouse" });
      fireEvent.mouseMove(markTrigger);
      await waitFor(() => expect(within(document.body).getAllByText("demo:fast", { selector: "[data-slot=tooltip-content]" })).toHaveLength(1));
    });

    test("the right button on a chat row opens the chat options at the pointer, and Open follows the chat", async () => {
      const { connection, ids } = await seed();
      open("#/models", connection);
      await waitFor(() => rowOf("Alpha"));
      expect(fireEvent.contextMenu(within(rowOf("Alpha")).getByRole("link"), { clientX: 40, clientY: 60 })).toBe(false);
      expect(await menuItems()).toEqual(["Open", "Open in split", "Pin session", "Rename", "Settings", "Automation scripts", "Copy session id", "Archive"]);
      expect(within(document.body).getByRole("menu", { name: "Actions for Alpha" })).toBeTruthy();
      fireEvent.click(within(document.body).getByRole("menuitem", { name: "Open" }));
      await waitFor(() => expect(window.location.hash).toContain(ids["Alpha"]!));
    });

    test("Escape closes the context menu", async () => {
      const { connection } = await seed();
      open("#/models", connection);
      await waitFor(() => rowOf("Alpha"));
      fireEvent.contextMenu(within(rowOf("Alpha")).getByRole("link"));
      fireEvent.keyDown(await waitFor(() => within(document.body).getByRole("menu")), { key: "Escape" });
      await waitUntilGone(() => within(document.body).queryByRole("menu"));
    });

    test("Rename from the context menu opens the rename dialog", async () => {
      const { connection } = await seed();
      open("#/models", connection);
      await waitFor(() => rowOf("Beta"));
      fireEvent.contextMenu(within(rowOf("Beta")).getByRole("link"));
      fireEvent.click(await waitFor(() => within(document.body).getByRole("menuitem", { name: "Rename" })));
      expect(await waitFor(() => within(document.body).getByRole("dialog"))).toBeTruthy();
    });

    test("a project row offers Open tasks (orchestrator), a subagent row the parent and no chat edits", async () => {
      const { connection } = await seed();
      const { client } = connection;
      const project = await client.projects.create({ name: "Menus" });
      const lead = (await client.sessions.create({ title: "Lead", project: project.id })).session.id;
      await client.turns.start({ sessionId: lead, message: "delegate it" });
      await waitFor(async () => expect((await client.sessions.subagents({ sessionId: lead })).items.length).toBe(1), { timeout: 3000 });
      open(`#/projects/${project.id}/sessions/${lead}`, connection);
      const nested = await waitFor(() => within(sidebar()).getByRole("list", { name: "Subagents" }), { timeout: 5000 });
      fireEvent.contextMenu(within(nested.closest("li")!).getAllByRole("link")[0]!);
      expect(await menuItems()).toContain("Open tasks");
      fireEvent.keyDown(within(document.body).getByRole("menu"), { key: "Escape" });
      await waitUntilGone(() => within(document.body).queryByRole("menu"));
      fireEvent.contextMenu(nested.querySelector("[data-slot=nested-agent]")!.querySelector("button")!);
      const items = await menuItems();
      expect(items).toEqual(expect.arrayContaining(["Open", "Open orchestrator", "Copy session id"]));
      expect(items).not.toContain("Rename");
      expect(items).not.toContain("Open tasks");
    });

    test.each([
      ["#/chats", "New session", "chat"],
      ["#/projects", "Choose a project to start an orchestrator session", "pick_project"],
    ])("at %s the rail button reads %s", async (hash, name, kind) => {
      open(hash);
      const button = await waitFor(() => within(document.body).getByLabelText(name, { selector: "[data-new-session]" }));
      expect(button.getAttribute("data-new-session")).toBe(kind);
      expect(button.textContent).toBe("");
      fireEvent.keyDown(button, { key: "ArrowDown" });
      const menu = await within(document.body).findByRole("menu", { name });
      expect(within(menu).getByText(kind === "chat" ? "Chats" : "Projects", { exact: true })).toBeTruthy();
      expect(within(menu).queryByRole("menuitem", { name: "Assistant" }) !== null).toBe(kind === "chat");
    });

    test("in a project the rail button opens a scoped session and offers project agents", async () => {
      const { connection } = await seed();
      const project = await connection.client.projects.create({ name: "Rail" });
      open(`#/projects/${project.id}`, connection);
      const button = await waitFor(() => within(document.body).getByLabelText("New orchestrator session", { selector: "[data-new-session]" }));
      expect(button.getAttribute("href")).toContain(`/projects/${project.id}/new`);
      fireEvent.keyDown(button, { key: "ArrowDown" });
      const menu = await within(document.body).findByRole("menu", { name: "New orchestrator session" });
      expect(within(menu).getByText("Projects", { exact: true })).toBeTruthy();
      expect(await within(menu).findByRole("menuitem", { name: "Assistant" })).toBeTruthy();
    });
  });

  describe("nested subagents", () => {
    test.each(["Chats", "Projects"])("in %s the disclosure leaves parent navigation intact and the expanded child opens its chat", async (segment) => {
      const { connection } = await seed();
      const { client } = connection;
      const project = segment === "Projects" ? await client.projects.create({ name: "Hierarchy" }) : null;
      const lead = (await client.sessions.create({ title: "Lead", ...(project === null ? {} : { project: project.id }) })).session.id;
      await client.turns.start({ sessionId: lead, message: "delegate it" });
      const child = await waitFor(async () => (await client.sessions.subagents({ sessionId: lead })).items[0]!.id, { timeout: 3000 });
      const base = project === null ? "/chats" : `/projects/${project.id}`;
      open(`#/sessions/${lead}`, connection);
      const nested = await waitFor(() => within(sidebar()).getByRole("list", { name: "Subagents" }), { timeout: 5000 });
      expect(within(sidebar()).getAllByRole("list", { name: "Subagents" })).toHaveLength(1);
      expect(nested.closest("li")!.textContent).toContain("Lead");
      const parent = nested.closest("li")!.querySelector("a")!;
      const disclosure = within(nested.closest("li")!).getByRole("button", { name: "Collapse 1 subagent of Lead" });
      expect(disclosure.getAttribute("data-slot")).toBe("subagent-toggle");
      expect(disclosure.closest("li") === nested.closest("li")).toBe(true);
      const strip = nested.parentElement!.querySelector<HTMLElement>("[data-slot=subagent-strip]")!;
      expect(strip.contains(disclosure)).toBe(true);
      expect(within(strip).getByRole("button", { name: /researcher:/ })).toBeTruthy();
      const revealRow = parent.closest("[data-reveal]")!.parentElement!;
      const section = revealRow.closest("[data-slot=session-section]")!;
      expect(section.getAttribute("data-slot")).toBe("session-section");
      expect(section.contains(strip)).toBe(true);
      expect(section.contains(nested)).toBe(true);
      expect(section.className.split(" ")).toContain("hover:bg-sidebar-accent/50");
      expect(section.className.split(" ")).toContain("has-[[aria-current=page]]:bg-sidebar-accent");
      expect(section.className.split(" ")).toContain("has-[[aria-haspopup=menu][aria-expanded=true]]:bg-sidebar-accent");
      expect(section.className).not.toContain("has-[[aria-expanded=true]]");
      expect(disclosure.getAttribute("aria-expanded")).toBe("true");
      const more = within(revealRow).getByRole("button", { name: "More options for Lead" });
      expect(more.parentElement!.className.split(" ")).toContain("data-[reveal=true]:opacity-100");
      expect(parent.closest("[data-reveal]") !== null).toBe(true);
      expect(disclosure.closest("[data-slot=subagent-strip]") === null).toBe(false);
      fireEvent.click(disclosure);
      expect(disclosure.getAttribute("aria-expanded")).toBe("false");
      expect(within(sidebar()).queryByRole("list", { name: "Subagents" })).toBeNull();
      expect(window.location.hash).toBe(`#${base}/sessions/${lead}`);
      expect(parent.getAttribute("aria-current")).toBe("page");
      expect(within(strip).getByRole("button", { name: /researcher:/ })).toBeTruthy();
      expect(within(strip).queryByRole("button", { name: /subagent of/ })).toBeNull();
      fireEvent.click(disclosure);
      const row = nested.querySelector<HTMLElement>("[data-slot=nested-agent]")!;
      expect(row.getAttribute("data-session")).toBe(child);
      expect(within(row).getByText("researcher")).toBeTruthy();
      expect(row.querySelector("[data-slot=subagent-state]")).not.toBeNull();
      fireEvent.click(within(row).getByRole("button"));
      await waitFor(() => expect(within(sidebar()).getByRole("list", { name: "Subagents" }).querySelector("[aria-current=page]")).not.toBeNull());
      expect(window.location.hash).toBe(`#${base}/sessions/${child}`);
    });

    test.each([
      ["a press on the open row", async (_lead: string, _child: string, row: HTMLElement) => { fireEvent.click(row); }],
      ["navigation from elsewhere", async (lead: string, _child: string, row: HTMLElement, other: string) => {
        window.location.hash = `#/chats/sessions/${other}`;
        await waitFor(() => expect(row.hasAttribute("aria-current")).toBe(false));
        window.location.hash = `#/sessions/${lead}`;
      }],
      ["a press on its subagent's strip icon", async (_lead: string, _child: string, row: HTMLElement) => { fireEvent.click(within(row.closest("li")!).getByRole("button", { name: /^researcher:/ })); }],
      ["navigation to its subagent", async (_lead: string, child: string) => { window.location.hash = `#/sessions/${child}`; }],
    ] as const)("%s expands a collapsed tree, which can be collapsed again", async (_how, select) => {
      const connection = demoConnection();
      const { client } = connection;
      const other = (await client.sessions.create({ title: "Other" })).session.id;
      const lead = (await client.sessions.create({ title: "Lead" })).session.id;
      await client.turns.start({ sessionId: lead, message: "delegate it" });
      const child = await waitFor(async () => (await client.sessions.subagents({ sessionId: lead })).items[0]!.id, { timeout: 3000 });
      open(`#/sessions/${lead}`, connection);
      const toggle = await waitFor(() => within(sidebar()).getByRole("button", { name: "Collapse 1 subagent of Lead" }), { timeout: 5000 });
      const row = toggle.closest("li")!.querySelector("a")!;
      fireEvent.click(toggle);
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
      await select(lead, child, row, other);
      await waitFor(() => expect(toggle.getAttribute("aria-expanded")).toBe("true"));
      fireEvent.click(toggle);
      expect(toggle.getAttribute("aria-expanded")).toBe("false");
    });

    test("with the subagent's tab shown, the chat's own row is selectable again: a click shows its Chat tab and marks it, not the subagent", async () => {
      const { connection } = await seed();
      const { client } = connection;
      const lead = (await client.sessions.create({ title: "Lead" })).session.id;
      await client.turns.start({ sessionId: lead, message: "delegate it" });
      await waitFor(async () => expect((await client.sessions.subagents({ sessionId: lead })).items.length).toBe(1), { timeout: 3000 });
      open(`#/sessions/${lead}`, connection);
      const nested = await waitFor(() => within(sidebar()).getByRole("list", { name: "Subagents" }), { timeout: 5000 });
      const rootRow = nested.closest("li")!.querySelector("a")!;
      expect(rootRow.getAttribute("aria-current")).toBe("page");
      fireEvent.click(within(nested).getByRole("button"));
      await waitFor(() => expect(rootRow.hasAttribute("aria-current")).toBe(false));
      fireEvent.click(rootRow);
      await waitFor(() => expect(rootRow.getAttribute("aria-current")).toBe("page"));
      expect(nested.querySelector("[aria-current=page]")).toBeNull();
    });
  });

  describe("settings opens the sidebar", () => {
    const state = () => sidebar().getAttribute("data-state");
    const toggle = () => fireEvent.keyDown(window, { key: "b", ctrlKey: true });
    const categories = () => within(sidebar()).getAllByRole("tab").length;
    const leave = async () => fireEvent.click(await within(document.body).findByLabelText("Home"));

    test("collapsed, then settings opens it with the categories, and leaving collapses it again", async () => {
      open("#/chats");
      await waitFor(() => sidebar());
      toggle();
      await waitFor(() => expect(state()).toBe("collapsed"));
      await openSettings();
      await waitFor(() => expect(state()).toBe("expanded"));
      await waitFor(() => expect(categories()).toBeGreaterThan(0));
      await leave();
      await waitFor(() => expect(state()).toBe("collapsed"));
    });

    test("open before: settings and leaving keep it open", async () => {
      open("#/chats");
      await waitFor(() => expect(state()).toBe("expanded"));
      await openSettings();
      await waitFor(() => expect(categories()).toBeGreaterThan(0));
      await leave();
      await waitFor(() => within(sidebar()).getByLabelText("Search session list"));
      expect(state()).toBe("expanded");
    });

    test("a manual close inside settings is respected", async () => {
      open("#/chats");
      await waitFor(() => sidebar());
      toggle();
      await waitFor(() => expect(state()).toBe("collapsed"));
      await openSettings();
      await waitFor(() => expect(state()).toBe("expanded"));
      toggle();
      await waitFor(() => expect(state()).toBe("collapsed"));
      await pause(50);
      expect(state()).toBe("collapsed");
    });

    test("a direct load of the settings route shows the categories in an open sidebar", async () => {
      open("#/settings");
      await waitFor(() => expect(categories()).toBeGreaterThan(0));
      expect(state()).toBe("expanded");
    });
  });
}
