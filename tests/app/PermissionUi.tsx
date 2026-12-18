import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { withDefaultText } from "@agent-harness/app/lib/Defaults";
import { PERMISSION_MODES, PermissionChoice, permissionModeOf } from "@agent-harness/app/features/chat/PermissionMode";
import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";

import { body, chat, press, type } from "./ComposerUi";
import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";

// The permission selector of the composer: one choice for how the session's approvals are answered, kept in its settings and remembered for the next session.

const [ASK, AUTO, FULL] = PERMISSION_MODES;
const labelOf = (choice: PermissionChoice): string => permissionModeOf(choice).label;
const KEY = "agent-harness.permission-mode";
const trigger = (form: ReturnType<typeof within>) => form.getByRole("button", { name: /^Permissions:/ });
const shownChoice = (form: ReturnType<typeof within>): string => trigger(form).getAttribute("aria-label")!.replace("Permissions: ", "");
const hasCheck = (item: HTMLElement): boolean => item.querySelector("[data-slot=dropdown-menu-radio-item-indicator] svg") !== null;
const settingsOf = async (client: Connection["client"], sessionId: string) => (await client.sessions.settings.get({ sessionId })).settings;
const permissionsIn = (config: unknown): unknown => (config as { agent?: { permissions?: unknown } }).agent?.permissions;
const connectionOf = (client: Connection["client"]): Connection => ({ mode: "demo", client, label: "Demo", dispose: async () => undefined });

// the default mode is marked "(default)" in the menu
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
    window.localStorage.removeItem(KEY);
  });
  afterEach(() => {
    cleanup();
    window.localStorage.removeItem(KEY);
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
    ])("choosing %s writes the session's permissions and the app remembers it", async (label, choice, mode, allow) => {
      const ui = await chat(false);
      await pick(ui.form, label);
      await waitFor(() => expect(shownChoice(ui.form)).toBe(label));
      expect(permissionsIn((await settingsOf(ui.client, ui.sessionId)).config)).toEqual({ mode, allow });
      expect(trigger(ui.form).getAttribute("data-choice")).toBe(choice);
      expect(window.localStorage.getItem(KEY)).toBe(choice);
    });

    test("going back to Always ask replaces the mode", async () => {
      const ui = await chat(false);
      await pick(ui.form, labelOf(PermissionChoice.AutoDecide));
      await waitFor(() => expect(shownChoice(ui.form)).toBe(labelOf(PermissionChoice.AutoDecide)));
      await pick(ui.form, labelOf(PermissionChoice.Ask));
      await waitFor(() => expect(shownChoice(ui.form)).toBe(labelOf(PermissionChoice.Ask)));
      expect(permissionsIn((await settingsOf(ui.client, ui.sessionId)).config)).toEqual({ mode: "manual", allow: [] });
    });

    test.each([
      ["accept_edits", PermissionChoice.Ask],
      ["approve_for_me", PermissionChoice.AutoDecide],
    ])("an old app's stored %s is migrated when the landing reads it", async (old, choice) => {
      window.localStorage.setItem(KEY, old);
      const demo = createDemoBackend({ validate: true });
      const connection: Connection = { mode: "demo", client: demo.client, label: "Demo", dispose: () => demo.client.close() };
      window.location.hash = "#/sessions";
      const view = render(<App connection={connection} />);
      const box = await waitFor(() => view.getByLabelText("Message") as HTMLTextAreaElement);
      expect(shownChoice(within(box.closest("form")!))).toBe(labelOf(choice));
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

    test("a new session starts with the last choice, and the landing shows it", async () => {
      window.localStorage.setItem(KEY, "full_access");
      const demo = createDemoBackend({ validate: true });
      const connection: Connection = { mode: "demo", client: demo.client, label: "Demo", dispose: () => demo.client.close() };
      window.location.hash = "#/sessions";
      const view = render(<App connection={connection} />);
      const box = await waitFor(() => view.getByLabelText("Message") as HTMLTextAreaElement);
      expect(shownChoice(within(box.closest("form")!))).toBe(labelOf(PermissionChoice.FullAccess));
      type(box, "hello");
      press(box, {});
      const created = await waitFor(async () => {
        const items = (await connection.client.sessions.list({})).items;
        return items.length === 1 ? items[0]! : null;
      });
      await waitFor(async () => expect(permissionsIn((await settingsOf(connection.client, created!.id)).config)).toMatchObject({ mode: "bypass_permissions" }));
    });

    test("the folder form offers full access to someone who works in full access, ask otherwise", async () => {
      const ui = await chat(false);
      const offered = async (): Promise<string> => {
        await waitFor(() => expect(window.location.hash).toStartWith("#/chats/")); // the booting app canonicalises its route: a hash set before that is replaced
        window.location.hash = "#/settings?tab=folders";
        const add = await waitFor(() => body().getByRole("button", { name: "Add folder" }));
        fireEvent.click(add);
        const select = await waitFor(() => body().getByLabelText("What the model may do there") as HTMLSelectElement);
        return select.value;
      };
      expect(await offered()).toBe("ask");
      cleanup();
      window.localStorage.setItem(KEY, "full_access");
      window.location.hash = `#/sessions/${ui.sessionId}`; // the first visit left the folders address: open the chat as `chat` does, so the next visit is a change
      const second = render(<App connection={connectionOf(ui.client)} />);
      await waitFor(() => second.getByLabelText("Message"));
      expect(await offered()).toBe("full");
    });
  });
}
