import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { withDefaultText } from "@agent-harness/app/lib/Defaults";
import { setPendingPermission } from "@agent-harness/app/features/chat/PendingPermission";
import { PERMISSION_MODES, PermissionChoice, permissionModeOf } from "@agent-harness/app/features/chat/PermissionMode";
import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";

import { body, chat, press, type } from "./ComposerUi";
import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";


const [ASK, AUTO, FULL] = PERMISSION_MODES;
const labelOf = (choice: PermissionChoice): string => permissionModeOf(choice).label;
const trigger = (form: ReturnType<typeof within>) => form.getByRole("button", { name: /^Permissions:/ });
const shownChoice = (form: ReturnType<typeof within>): string => trigger(form).getAttribute("aria-label")!.replace("Permissions: ", "");
const hasCheck = (item: HTMLElement): boolean => item.querySelector("[data-slot=dropdown-menu-radio-item-indicator] svg") !== null;
const settingsOf = async (client: Connection["client"], sessionId: string) => (await client.sessions.settings.get({ sessionId })).settings;
const permissionsIn = (config: unknown): unknown => (config as { agent?: { permissions?: unknown } }).agent?.permissions;
const connectionOf = (client: Connection["client"]): Connection => ({ mode: "demo", client, label: "Demo", dispose: async () => undefined });

const itemName = (label: string): string => (label === ASK!.label ? withDefaultText(label) : label);

async function pick(form: ReturnType<typeof within>, label: string): Promise<void> {
  fireEvent.click(trigger(form));
  const menu = await waitFor(() => body().getByRole("menu"));
  fireEvent.click(within(menu).getByRole("menuitemradio", { name: itemName(label) }));
  await waitUntilGone(() => body().queryByRole("menu"));
}

export function permissionTests(): void {
  beforeEach(() => {
    window.location.hash = "";
    setPendingPermission(null);
  });
  afterEach(() => {
    cleanup();
    setPendingPermission(null);
  });

  describe("the permission selector", () => {
    test("lists exactly three choices, a session starts with Always ask, and the trigger is the icon alone, named by the mode", async () => {
      const ui = await chat(false);
      expect(shownChoice(ui.form)).toBe(ASK!.label);
      expect(trigger(ui.form).textContent).toBe("");
      expect(trigger(ui.form).querySelector("svg")).not.toBeNull();
      fireEvent.click(trigger(ui.form));
      const menu = await waitFor(() => body().getByRole("menu"));
      expect(within(menu).getAllByRole("menuitemradio").map((item) => item.textContent)).toEqual(PERMISSION_MODES.map((mode) => itemName(mode.label)));
    });

    test("hovering the trigger shows a tooltip with the current mode's label", async () => {
      const ui = await chat(false);
      await pick(ui.form, labelOf(PermissionChoice.FullAccess));
      await waitFor(() => expect(shownChoice(ui.form)).toBe(labelOf(PermissionChoice.FullAccess)));
      fireEvent.pointerEnter(trigger(ui.form), { pointerType: "mouse" });
      fireEvent.mouseEnter(trigger(ui.form));
      await waitFor(() => expect(document.body.querySelector("[data-slot=tooltip-content]")?.textContent).toBe(labelOf(PermissionChoice.FullAccess)));
    });

    test.each(PERMISSION_MODES.map((mode) => [mode.label, mode.tooltip]))("the item %s shows its tooltip on hover or focus and names it as its description", async (label, tooltip) => {
      const ui = await chat(false);
      fireEvent.click(trigger(ui.form));
      const menu = await waitFor(() => body().getByRole("menu"));
      const item = within(menu).getByRole("menuitemradio", { name: itemName(label) });
      expect(document.getElementById(item.getAttribute("aria-describedby")!)?.textContent).toBe(tooltip);
      fireEvent.pointerEnter(item, { pointerType: "mouse" });
      fireEvent.mouseEnter(item);
      fireEvent.focus(item);
      await waitFor(() => expect(document.body.querySelector("[data-slot=tooltip-content]")?.textContent).toBe(tooltip));
    });

    test.each(PERMISSION_MODES.map((mode) => [mode.label, mode.id]))("with %s selected the trigger names it and only its row shows the check mark", async (label, id) => {
      const ui = await chat(false);
      if (id !== PermissionChoice.Ask) {
        await pick(ui.form, label);
        await waitFor(() => expect(shownChoice(ui.form)).toBe(label));
      }
      expect(trigger(ui.form).textContent).toBe("");
      expect(trigger(ui.form).querySelector("svg")).not.toBeNull();
      fireEvent.click(trigger(ui.form));
      const menu = await waitFor(() => body().getByRole("menu"));
      const rows = within(menu).getAllByRole("menuitemradio");
      expect(rows.filter(hasCheck).map((row) => row.textContent)).toEqual([itemName(label)]);
      expect(rows.filter((row) => row.getAttribute("aria-checked") === "true").map((row) => row.textContent)).toEqual([itemName(label)]);
      expect(menu.querySelector(".rounded-full")).toBeNull();
    });

    test.each([
      [labelOf(PermissionChoice.AutoDecide), "auto_decide", "auto", []],
      [labelOf(PermissionChoice.FullAccess), "full_access", "bypass_permissions", []],
    ])("choosing %s writes the session's permissions", async (label, choice, mode, allow) => {
      const ui = await chat(false);
      await pick(ui.form, label);
      await waitFor(() => expect(shownChoice(ui.form)).toBe(label));
      expect(permissionsIn((await settingsOf(ui.client, ui.sessionId)).config)).toEqual({ mode, allow });
      expect(trigger(ui.form).getAttribute("data-choice")).toBe(choice);
    });

    test("going back to Always ask replaces the mode", async () => {
      const ui = await chat(false);
      await pick(ui.form, labelOf(PermissionChoice.AutoDecide));
      await waitFor(() => expect(shownChoice(ui.form)).toBe(labelOf(PermissionChoice.AutoDecide)));
      await pick(ui.form, labelOf(PermissionChoice.Ask));
      await waitFor(() => expect(shownChoice(ui.form)).toBe(labelOf(PermissionChoice.Ask)));
      expect(permissionsIn((await settingsOf(ui.client, ui.sessionId)).config)).toEqual({ mode: "manual", allow: [] });
    });

    test("Full access reads as a warning", async () => {
      const ui = await chat(false);
      await pick(ui.form, labelOf(PermissionChoice.FullAccess));
      await waitFor(() => expect(trigger(ui.form).className).toContain("text-amber"));
    });

    test("a session that already holds a choice shows it when it is opened", async () => {
      const ui = await chat(false);
      await ui.client.sessions.settings.update({ sessionId: ui.sessionId, config: { agent: { permissions: { mode: "auto", allow: [] } } } as never });
      cleanup();
      window.location.hash = `#/sessions/${ui.sessionId}`;
      const view = render(<App connection={connectionOf(ui.client)} />);
      const box = await waitFor(() => view.getByLabelText("Message"));
      await waitFor(() => expect(shownChoice(within(box.closest("form")!))).toBe(labelOf(PermissionChoice.AutoDecide)));
    });

    const landing = async (): Promise<{ readonly connection: Connection; readonly box: HTMLTextAreaElement; readonly view: ReturnType<typeof render> }> => {
      const demo = createDemoBackend({ validate: true });
      const connection: Connection = { mode: "demo", client: demo.client, label: "Demo", dispose: () => demo.client.close() };
      window.location.hash = "#/sessions";
      const view = render(<App connection={connection} />);
      const box = await waitFor(() => view.getByLabelText("Message") as HTMLTextAreaElement);
      return { connection, box, view };
    };

    test("a mode picked on the landing is used by the session it makes and becomes the default of its type, so the next landing shows it", async () => {
      const { connection, box, view } = await landing();
      expect(shownChoice(within(box.closest("form")!))).toBe(labelOf(PermissionChoice.Ask));
      await pick(within(box.closest("form")!), labelOf(PermissionChoice.FullAccess));
      await waitFor(() => expect(shownChoice(within(box.closest("form")!))).toBe(labelOf(PermissionChoice.FullAccess)));
      type(box, "hello");
      press(box, {});
      const created = await waitFor(async () => {
        const items = (await connection.client.sessions.list({})).items;
        return items.length === 1 ? items[0]! : null;
      });
      await waitFor(async () => expect(permissionsIn((await settingsOf(connection.client, created!.id)).config)).toMatchObject({ mode: "bypass_permissions" }));
      view.unmount();
      window.location.hash = "#/sessions";
      const next = render(<App connection={connection} />);
      const again = await waitFor(() => next.getByLabelText("Message") as HTMLTextAreaElement);
      await waitFor(() => expect(shownChoice(within(again.closest("form")!))).toBe(labelOf(PermissionChoice.FullAccess)));
    });

    test("a mode picked in a session is saved as the default of the type of that session, which the Sessions settings then show", async () => {
      const ui = await chat(false);
      await pick(ui.form, labelOf(PermissionChoice.AutoDecide));
      const code = (await ui.client.sessionTypes.list({})).items[0]!.code;
      await waitFor(async () => expect(permissionsIn((await ui.client.sessionTypes.settings.get({ code })).settings?.config)).toMatchObject({ mode: "auto" }));
      cleanup();
      window.location.hash = "#/settings?tab=types";
      const view = render(<App connection={connectionOf(ui.client)} />);
      const approvals = await waitFor(() => view.getByRole("region", { name: "Approvals" }));
      await waitFor(() => expect(within(approvals).getByRole("combobox", { name: "Default approval mode" }).textContent).toContain("Auto decide"));
    });

    test("with nothing picked, the landing shows the mode its session type sets and a new session writes none of its own", async () => {
      const demo = createDemoBackend({ validate: true });
      const connection: Connection = { mode: "demo", client: demo.client, label: "Demo", dispose: () => demo.client.close() };
      const [first] = (await connection.client.sessionTypes.list({})).items;
      const stored = (await connection.client.sessionTypes.settings.get({ code: first!.code })).settings;
      await connection.client.sessionTypes.settings.update({ code: first!.code, config: { ...(stored?.config ?? {}), agent: { permissions: { mode: "auto" } } } as never, replace: true, expectedVersion: stored?.version ?? 0 } as never);
      window.location.hash = "#/sessions";
      const view = render(<App connection={connection} />);
      const box = await waitFor(() => view.getByLabelText("Message") as HTMLTextAreaElement);
      await waitFor(() => expect(shownChoice(within(box.closest("form")!))).toBe(labelOf(PermissionChoice.AutoDecide)));
      type(box, "hello");
      press(box, {});
      const created = await waitFor(async () => {
        const items = (await connection.client.sessions.list({})).items;
        return items.length === 1 ? items[0]! : null;
      });
      expect(permissionsIn((await settingsOf(connection.client, created!.id)).config)).toBeUndefined();
    });
  });
}
