import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { cleanup, fireEvent, releaseDom, render, waitFor, waitUntilGone, within } from "./Dom";

import { App } from "@agent-harness/app/App";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { ToolGroupEditorDialog } from "@agent-harness/app/features/settings/ToolGroupEditorDialog";
import type { GroupDraft } from "@agent-harness/app/features/settings/ToolGroupEditor";
import { ToolGroupAccessId, ToolGroupPrefix } from "../../packages/core/src/ToolGroups";


// The Tools tab with tool groups (docs/TOOL_GROUPS.md, "Tools tab") on the demo world: the grouped list, the switcher, folding a section, and the editor dialog.

releaseDom();
beforeEach(() => {
  window.location.hash = "";
});
afterEach(() => cleanup());

const open = async () => {
  const demo = createDemoBackend({ validate: true });
  window.location.hash = "#/settings?tab=tools";
  const view = render(<App connection={{ mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() }} />);
  const region = await waitFor(() => view.getByRole("region", { name: "Tool catalogue" }));
  await waitFor(() => expect(region.querySelector("[data-group]")).not.toBeNull());
  return { view, region, client: demo.client };
};

const section = (region: HTMLElement, id: string): HTMLElement => region.querySelector<HTMLElement>(`[data-group="${id}"]`)!;
const body = () => within(document.body);

/** Fill the editor's name and add one pattern member. */
function fill(name: string, pattern: string): void {
  fireEvent.change(body().getByLabelText("Group name"), { target: { value: name } });
  fireEvent.change(body().getByLabelText("Pattern"), { target: { value: pattern } });
  fireEvent.click(body().getByRole("button", { name: "Add pattern" }));
}

describe("the grouped Tools tab", () => {
  test.each([
    [ToolGroupAccessId.Read, "2 / 2 enabled"],
    [ToolGroupAccessId.Write, "2 / 2 enabled"],
    [`${ToolGroupPrefix.Plugin}builtin`, "4 / 4 enabled"],
  ])("the section %s says %s in its heading", async (id, count) => {
    const ui = await open();
    expect(section(ui.region, id).querySelector("[data-slot=group-count]")!.textContent).toContain(count);
  });

  test("a tool in several groups is listed under each", async () => {
    const ui = await open();
    expect(ui.region.querySelectorAll("[data-tool=bash]").length).toBe(2);
  });

  test("the switcher narrows the list to one group", async () => {
    const ui = await open();
    fireEvent.change(within(ui.region).getByLabelText("Group"), { target: { value: ToolGroupAccessId.Read } });
    await waitFor(() => expect(ui.region.querySelectorAll("[data-group]").length).toBe(1));
    expect(ui.region.querySelector("[data-tool=bash]")).toBeNull();
    expect(ui.region.querySelector("[data-tool=lookup]")).not.toBeNull();
  });

  test("a heading folds its section and opens it again", async () => {
    const ui = await open();
    const head = within(section(ui.region, ToolGroupAccessId.Read)).getByRole("button", { name: /^Read/ });
    expect(head.getAttribute("aria-expanded")).toBe("true");
    fireEvent.click(head);
    expect(head.getAttribute("aria-expanded")).toBe("false");
    expect(section(ui.region, ToolGroupAccessId.Read).querySelector("[data-tool]")).toBeNull();
    fireEvent.click(head);
    expect(section(ui.region, ToolGroupAccessId.Read).querySelector("[data-tool]")).not.toBeNull();
  });

  test("a derived group has no Edit or Delete", async () => {
    const ui = await open();
    expect(within(section(ui.region, ToolGroupAccessId.Read)).queryByRole("button", { name: /^(Edit|Delete)/ })).toBeNull();
  });
});

describe("the group editor", () => {
  test("a new group is saved, listed first with its count, and can be deleted", async () => {
    const ui = await open();
    fireEvent.click(within(ui.region).getByRole("button", { name: "New group" }));
    expect((body().getByRole("button", { name: "Save" }) as HTMLButtonElement).disabled).toBe(true);
    fill("Clock tools", "current_*");
    expect(body().getByRole("status", { name: "Pattern preview" })).toBeTruthy();
    expect(body().getByRole("list", { name: "Members" }).textContent).toContain("1 tool: current_time");
    fireEvent.click(body().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(section(ui.region, "clock-tools")).not.toBeNull());
    expect(section(ui.region, "clock-tools").querySelector("[data-slot=group-count]")!.textContent).toContain("1 / 1 enabled");
    fireEvent.click(within(section(ui.region, "clock-tools")).getByRole("button", { name: "Delete Clock tools" }));
    fireEvent.click(await waitFor(() => body().getByRole("button", { name: "Delete" })));
    await waitUntilGone(() => section(ui.region, "clock-tools"));
  });

  test("a pattern that matches nothing is warned in the editor and noted in the list", async () => {
    const ui = await open();
    fireEvent.click(within(ui.region).getByRole("button", { name: "New group" }));
    fill("Nothing", "zzz_*");
    expect(body().getByRole("list", { name: "Members" }).textContent).toContain("matches no tool now");
    fireEvent.click(body().getByRole("button", { name: "Save" }));
    await waitFor(() => expect(section(ui.region, "nothing")).not.toBeNull());
    expect(section(ui.region, "nothing").querySelector("[data-slot=matches-nothing]")).not.toBeNull();
  });

  test("a name that is taken is refused with the host's words and the draft stays", async () => {
    const ui = await open();
    await ui.client.toolGroups.put({ groupId: "other", name: "Mine", description: "", members: ["lookup"] });
    fireEvent.click(within(ui.region).getByRole("button", { name: "New group" }));
    fill("Mine", "lookup");
    fireEvent.click(body().getByRole("button", { name: "Save" }));
    await waitFor(() => body().getByText(/a group named "Mine" exists/));
    expect((body().getByLabelText("Group name") as HTMLInputElement).value).toBe("Mine");
  });
});

describe("the editor dialog by itself", () => {
  const tools = ["bash", "lookup"];
  const mount = async (initial: GroupDraft, current: GroupDraft | null, names = tools) => {
    const demo = createDemoBackend({ validate: true });
    const page = (props: { current: GroupDraft | null; tools: string[] }) => (
      <ClientProvider value={{ client: demo.client, mode: "demo", label: "Demo" }}>
        <QueryClientProvider client={createQueryClient()}>
          <ToolGroupEditorDialog initial={initial} current={props.current} tools={props.tools} onClose={() => {}} />
        </QueryClientProvider>
      </ClientProvider>
    );
    const view = render(page({ current, tools: names }));
    await waitFor(() => body().getByRole("dialog"));
    return { rerender: (props: { current: GroupDraft | null; tools: string[] }) => view.rerender(page(props)) };
  };
  const derived: GroupDraft = { id: `${ToolGroupPrefix.Plugin}builtin`, name: "builtin", description: "", members: ["bash"] };
  const own: GroupDraft = { id: "mine", name: "Mine", description: "", members: ["bash"] };

  test("a derived id is refused with the host's message", async () => {
    await mount(derived, derived);
    fireEvent.click(body().getByRole("button", { name: "Save" }));
    await waitFor(() => body().getByText(/is derived from the registry/));
  });

  test.each([
    ["the group changed", { current: { ...own, members: ["bash", "lookup"] }, tools }],
    ["the group was removed", { current: null, tools }],
    ["the tools changed", { current: own, tools: [...tools, "write_note"] }],
  ])("a draft still open is marked outdated when %s", async (_why, next) => {
    const ui = await mount(own, own);
    expect(document.querySelector("[data-slot=outdated-notice]")).toBeNull();
    ui.rerender(next);
    await waitFor(() => expect(document.querySelector("[data-slot=outdated-notice]")).not.toBeNull());
  });
});
