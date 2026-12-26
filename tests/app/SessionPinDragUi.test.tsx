import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ReactNode } from "react";

import { cleanup, fireEvent, quietActEnvironment, releaseDom, render, waitFor, waitUntilGone, within } from "./Dom";

import { TooltipProvider } from "@agent-harness/app/components/ui/tooltip";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { AutomationProvider } from "@agent-harness/app/features/automation/AutomationProvider";
import { resetFlags } from "@agent-harness/app/features/settings/Flags";
import { SessionList } from "@agent-harness/app/features/sidebar/SessionList";
import { useSessionPinDrag } from "@agent-harness/app/features/sidebar/SessionPinDrag";
import type { PinEdge } from "@agent-harness/app/features/sidebar/SessionPinDrag";
import { SessionPicker } from "@agent-harness/app/features/sessions/SessionPicker";


quietActEnvironment();
releaseDom();
afterEach(cleanup);

const PIN_KEY = "agent-harness-app.session-pins." + JSON.stringify(["demo-user", null]);
const seedPins = (ids: readonly string[]) => window.localStorage.setItem(PIN_KEY, JSON.stringify(ids));
const storedPins = (): string[] => JSON.parse(window.localStorage.getItem(PIN_KEY) ?? "[]") as string[];

const ROW = { left: 10, right: 210, width: 200, height: 40, gap: 8 };
function stubBoxes(rows: readonly HTMLElement[]): void {
  rows.forEach((row, index) => {
    const top = index * (ROW.height + ROW.gap);
    const box = { left: ROW.left, right: ROW.right, top, bottom: top + ROW.height, width: ROW.width, height: ROW.height, x: ROW.left, y: top, toJSON: () => ({}) } as DOMRect;
    row.getBoundingClientRect = () => box;
  });
}

const body = () => within(document.body);
const preview = (): HTMLElement | null => document.querySelector("[data-slot=session-pin-drag-preview]");
const line = (): HTMLElement | null => document.querySelector("[data-slot=session-pin-drop-line]");
const marked = (root: ParentNode = document): string[] => Array.from(root.querySelectorAll<HTMLElement>("[data-session-pin-id]")).map((row) => row.getAttribute("data-session-pin-id") ?? "");

async function world(titles: readonly string[]) {
  const demo = createDemoBackend({ validate: true });
  const connection: Connection = { mode: "demo", client: demo.client, label: "Demo", dispose: () => demo.client.close() };
  const ids: Record<string, string> = {};
  for (const title of titles) {
    ids[title] = (await demo.client.sessions.create({ title })).session.id;
    await new Promise((resolve) => setTimeout(resolve, 2));
  }
  const queries = createQueryClient();
  const show = (node: ReactNode) => render(
    <ClientProvider value={connection}>
      <QueryClientProvider client={queries}>
        <TooltipProvider>
          <AutomationProvider>{node}</AutomationProvider>
        </TooltipProvider>
      </QueryClientProvider>
    </ClientProvider>,
  );
  return { demo, connection, ids, show };
}

describe("sidebar pinned session drag", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.location.hash = "";
  });
  afterEach(() => resetFlags());

  test("dragging by the pin handle shows a preview and insertion line, then moves the pin", async () => {
    const { ids, show } = await world(["Alpha", "Beta", "Gamma", "Delta"]);
    seedPins([ids.Alpha!, ids.Beta!, ids.Gamma!]);
    const view = show(<SessionList query="" currentId={null} projectId={null} />);
    await waitFor(() => expect(marked()).toEqual([ids.Alpha!, ids.Beta!, ids.Gamma!]));

    const rows = Array.from(document.querySelectorAll<HTMLElement>("[data-session-pin-id]"));
    const handle = rows[0]!.querySelector<HTMLElement>("[data-slot=session-pin-handle]")!;
    expect(handle).not.toBeNull();
    expect(handle.getAttribute("draggable")).toBe("false");
    const grid = handle.parentElement!;
    expect(grid.className).toContain("grid-cols-[0px_minmax(0,1fr)_0px]");
    expect(grid.className).toContain("[@media(hover:none)]:grid-cols-[var(--chrome-control-height)_minmax(0,1fr)_var(--chrome-control-height)]");
    expect(handle.dataset.reveal).toBe("false");
    fireEvent.pointerEnter(grid);
    expect(handle.dataset.reveal).toBe("true");
    expect(grid.lastElementChild?.getAttribute("data-reveal")).toBe("true");
    fireEvent.pointerLeave(grid);
    expect(handle.dataset.reveal).toBe("false");
    expect(rows[0]!.querySelector("a")!.getAttribute("draggable")).toBe("true");
    expect(within(view.getByText("Delta").closest("li")!).queryByText("Delta")?.closest("[data-slot=session-pin-handle]")).toBeNull();
    stubBoxes(rows);

    fireEvent.pointerDown(handle, { button: 0, clientX: 100, clientY: 10, pointerId: 1 });
    expect(preview()).toBeNull();
    fireEvent.pointerMove(window, { clientX: 100, clientY: 120, pointerId: 1 });
    await waitFor(() => expect(preview()).not.toBeNull());
    expect(preview()!.textContent).toContain("Alpha");
    await waitFor(() => expect(line()).not.toBeNull());
    expect(line()!.getAttribute("data-target")).toBe(ids.Gamma!);
    expect(line()!.getAttribute("data-edge")).toBe("after");
    expect(line()!.style.top).toBe("134px");
    expect(line()!.style.left).toBe("10px");
    expect(line()!.style.width).toBe("200px");

    fireEvent.pointerUp(window, { clientX: 100, clientY: 120, pointerId: 1 });
    await waitUntilGone(() => preview());
    await waitUntilGone(() => line());
    await waitFor(() => expect(marked()).toEqual([ids.Beta!, ids.Gamma!, ids.Alpha!]));
    expect(storedPins()).toEqual([ids.Beta!, ids.Gamma!, ids.Alpha!]);
  });

  test("a pinned row keeps its click, context menu and dock drag; Escape and other pointers do not drop", async () => {
    const { ids, show } = await world(["Alpha", "Beta"]);
    seedPins([ids.Alpha!, ids.Beta!]);
    const view = show(<SessionList query="" currentId={null} projectId={null} />);
    await waitFor(() => expect(marked()).toEqual([ids.Alpha!, ids.Beta!]));
    const rows = Array.from(document.querySelectorAll<HTMLElement>("[data-session-pin-id]"));
    stubBoxes(rows);

    fireEvent.click(within(rows[0]!).getByText("Alpha").closest("a")!);
    await waitFor(() => expect(window.location.hash).toContain(ids.Alpha!));

    fireEvent.contextMenu(view.getByText("Beta"));
    const menu = await body().findByRole("menu", { name: "Actions for Beta" });
    expect(within(menu).getByRole("menuitem", { name: "Unpin session" })).toBeTruthy();
    expect(preview()).toBeNull();
    fireEvent.keyDown(menu, { key: "Escape" });
    await waitUntilGone(() => body().queryByRole("menu", { name: "Actions for Beta" }));

    const betaHandle = within(rows[1]!).getByText("Beta").closest("[data-session-pin-id]")!.querySelector<HTMLElement>("[data-slot=session-pin-handle]")!;
    fireEvent.pointerDown(betaHandle, { button: 2, clientX: 100, clientY: 60, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 100, clientY: 10, pointerId: 1 });
    fireEvent.pointerDown(betaHandle, { button: 0, clientX: 100, clientY: 60, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 100, clientY: 10, pointerId: 1 });
    await waitFor(() => expect(preview()).not.toBeNull());
    fireEvent.keyDown(window, { key: "Escape" });
    await waitUntilGone(() => preview());
    await waitUntilGone(() => line());
    expect(storedPins()).toEqual([ids.Alpha!, ids.Beta!]);
    fireEvent.pointerUp(window, { clientX: 100, clientY: 10, pointerId: 1 });

    const alphaHandle = rows[0]!.querySelector<HTMLElement>("[data-slot=session-pin-handle]")!;
    fireEvent.pointerDown(alphaHandle, { button: 0, clientX: 100, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 100, clientY: 80, pointerId: 2 });
    expect(preview()).toBeNull();
    fireEvent.pointerMove(window, { clientX: 100, clientY: 80, pointerId: 1 });
    await waitFor(() => expect(preview()).not.toBeNull());
    fireEvent.pointerUp(window, { clientX: 100, clientY: 80, pointerId: 2 });
    expect(preview()).not.toBeNull();
    fireEvent.pointerUp(window, { clientX: 100, clientY: 80, pointerId: 1 });
    await waitUntilGone(() => preview());
    await waitFor(() => expect(storedPins()).toEqual([ids.Beta!, ids.Alpha!]));
  });

  test("a single pinned session has no reorder handle", async () => {
    const { ids, show } = await world(["Alpha", "Beta"]);
    seedPins([ids.Alpha!]);
    const view = show(<SessionList query="" currentId={null} projectId={null} />);
    await waitFor(() => expect(view.getByLabelText("Pinned session")).toBeTruthy());
    expect(document.querySelector("[data-slot=session-pin-handle]")).toBeNull();
    expect(document.querySelector("[data-session-pin-id]")).toBeNull();
  });
});

describe("session picker pinned drag", () => {
  beforeEach(() => {
    window.localStorage.clear();
    window.location.hash = "";
  });

  test("dragging a pinned option shows the preview and line, moves the pin and does not select the session", async () => {
    const { ids, show } = await world(["Alpha", "Beta", "Gamma"]);
    seedPins([ids.Alpha!, ids.Beta!, ids.Gamma!]);
    const view = show(<SessionPicker currentId={ids.Alpha!} title="Alpha" />);
    fireEvent.click(await view.findByRole("button", { name: "Choose a session" }));
    await waitFor(() => expect(marked()).toEqual([ids.Alpha!, ids.Beta!, ids.Gamma!]));
    expect(document.querySelector("[data-session-pin-list]")).not.toBeNull();
    const options = Array.from(document.querySelectorAll<HTMLElement>("[data-session-pin-id]"));
    stubBoxes(options);
    const gamma = options[2]!;

    fireEvent.pointerDown(gamma, { button: 0, clientX: 100, clientY: 100, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 100, clientY: 10, pointerId: 1 });
    await waitFor(() => expect(preview()).not.toBeNull());
    expect(preview()!.textContent).toContain("Gamma");
    await waitFor(() => expect(line()).not.toBeNull());
    expect(line()!.getAttribute("data-target")).toBe(ids.Alpha!);
    expect(line()!.getAttribute("data-edge")).toBe("before");

    fireEvent.pointerUp(window, { clientX: 100, clientY: 10, pointerId: 1 });
    fireEvent.click(gamma);
    await waitUntilGone(() => preview());
    await waitFor(() => expect(marked()).toEqual([ids.Gamma!, ids.Alpha!, ids.Beta!]));
    expect(storedPins()).toEqual([ids.Gamma!, ids.Alpha!, ids.Beta!]);
    expect(window.location.hash).toBe("");
    expect(body().queryByRole("listbox")).not.toBeNull();

    fireEvent.contextMenu(document.querySelector<HTMLElement>(`[data-session-pin-id="${ids.Alpha!}"]`)!);
    const menu = await body().findByRole("menu", { name: "Actions for Alpha" });
    expect(within(menu).getByRole("menuitem", { name: "Unpin session" })).toBeTruthy();
    expect(preview()).toBeNull();
  });

  test("a press without movement still selects the session", async () => {
    const { ids, show } = await world(["Alpha", "Beta"]);
    seedPins([ids.Alpha!, ids.Beta!]);
    const view = show(<SessionPicker currentId={ids.Alpha!} title="Alpha" />);
    fireEvent.click(await view.findByRole("button", { name: "Choose a session" }));
    await waitFor(() => expect(marked()).toEqual([ids.Alpha!, ids.Beta!]));
    const beta = document.querySelector<HTMLElement>(`[data-session-pin-id="${ids.Beta!}"]`)!;
    stubBoxes(Array.from(document.querySelectorAll<HTMLElement>("[data-session-pin-id]")));
    fireEvent.pointerDown(beta, { button: 0, clientX: 100, clientY: 60, pointerId: 1 });
    fireEvent.pointerUp(window, { clientX: 100, clientY: 60, pointerId: 1 });
    fireEvent.click(beta);
    await waitFor(() => expect(window.location.hash).toContain(ids.Beta!));
    expect(storedPins()).toEqual([ids.Alpha!, ids.Beta!]);
  });
});

describe("pinned drag stale list", () => {
  test("a removed target clears the drop and a removed source cancels the drag without moving", async () => {
    const moves: string[] = [];
    const onMove = (source: string, target: string, edge: PinEdge) => moves.push(`${source}>${target}:${edge}`);
    function Harness({ ids }: { readonly ids: readonly string[] }) {
      const drag = useSessionPinDrag({ ids, titleOf: (id) => id.toUpperCase(), onMove });
      return (
        <ul data-session-pin-list="">
          {ids.map((id) => (
            <li key={id} data-session-pin-id={id}>
              <span data-slot="session-pin-handle" {...drag.rowProps(id)}>{id}</span>
            </li>
          ))}
          {drag.overlay}
        </ul>
      );
    }
    const view = render(<Harness ids={["a", "b", "c"]} />);
    const rows = () => Array.from(document.querySelectorAll<HTMLElement>("[data-session-pin-id]"));
    stubBoxes(rows());
    const handleOf = (id: string) => document.querySelector<HTMLElement>(`[data-session-pin-id="${id}"] [data-slot=session-pin-handle]`)!;

    fireEvent.pointerDown(handleOf("a"), { button: 0, clientX: 100, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 100, clientY: 120, pointerId: 1 });
    await waitFor(() => expect(line()?.getAttribute("data-target")).toBe("c"));
    expect(preview()!.textContent).toContain("A");

    view.rerender(<Harness ids={["a", "b"]} />);
    await waitUntilGone(() => line());
    stubBoxes(rows());
    fireEvent.pointerUp(window, { clientX: 100, clientY: 120, pointerId: 1 });
    await waitUntilGone(() => preview());
    expect(moves).toEqual([]);

    stubBoxes(rows());
    fireEvent.pointerDown(handleOf("a"), { button: 0, clientX: 100, clientY: 10, pointerId: 1 });
    fireEvent.pointerMove(window, { clientX: 100, clientY: 80, pointerId: 1 });
    await waitFor(() => expect(line()).not.toBeNull());
    view.rerender(<Harness ids={["b"]} />);
    await waitUntilGone(() => preview());
    await waitUntilGone(() => line());
    fireEvent.pointerUp(window, { clientX: 100, clientY: 80, pointerId: 1 });
    expect(moves).toEqual([]);
  });
});
