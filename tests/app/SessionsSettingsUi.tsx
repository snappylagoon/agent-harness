import { afterEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";

import { choosePopupOption, cleanup, fireEvent, render, waitFor, within } from "./Dom";
import { replaceEditorText } from "./EditorDom";


const COMPACTION_VIEW = "#/settings?tab=types&view=compaction";
const MEMORY_VIEW = "#/settings?tab=types&view=memory";

function open(hash: string) {
  const demo = createDemoBackend({ validate: true });
  const connection: Connection = { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
  window.location.hash = hash;
  return { view: render(<App connection={connection} />), connection };
}

const header = (container: HTMLElement): HTMLElement => container.querySelector("[data-slot=sessions-header]") as HTMLElement;

export function sessionsSettingsTests(): void {
  describe("the Sessions settings page", () => {
    afterEach(() => cleanup());

    test("Compaction lists only compaction, Memory only memory", async () => {
      const { view } = open(COMPACTION_VIEW);
      await waitFor(() => view.getByRole("region", { name: "Compaction" }));
      expect(view.queryByRole("region", { name: "Memory" })).toBeNull();
      expect(view.queryByRole("region", { name: "Limits" })).toBeNull();
      view.unmount();
      const memory = open(MEMORY_VIEW);
      await waitFor(() => memory.view.getByRole("region", { name: "Memory" }));
      expect(memory.view.queryByRole("region", { name: "Compaction" })).toBeNull();
    });

    test("the header stays on top and switches views", async () => {
      const { view } = open(COMPACTION_VIEW);
      await waitFor(() => view.getByRole("region", { name: "Compaction" }));
      const bar = header(view.container);
      expect(bar.className).toContain("sticky");
      expect(within(bar).queryByRole("navigation")).toBeNull();
      fireEvent.click(within(bar).getByRole("button", { name: "General" }));
      await waitFor(() => view.getByText("Operations model"));
    });

    test("the compaction switch is on by default, and off is saved for compaction only", async () => {
      const { view, connection } = open(COMPACTION_VIEW);
      const compaction = await waitFor(() => view.getByRole("region", { name: "Compaction" }));
      const toggle = within(compaction).getByRole("switch", { name: "Compact context automatically" });
      expect(toggle.getAttribute("aria-checked")).toBe("true");
      fireEvent.click(toggle);
      fireEvent.click(view.getByRole("button", { name: "Save settings" }));
      await waitFor(async () => {
        const code = (await connection.client.sessionTypes.list({})).items[0]!.code;
        const config = (await connection.client.sessionTypes.settings.get({ code })).settings?.config as { operations?: { compaction?: { enabled?: boolean } } } | undefined;
        expect(config?.operations?.compaction?.enabled).toBe(false);
      });
    });

    test("replay history to external harnesses defaults off and saves the operation option", async () => {
      const { view, connection } = open(COMPACTION_VIEW);
      const compaction = await waitFor(() => view.getByRole("region", { name: "Compaction" }));
      const toggle = within(compaction).getByRole("switch", { name: "Replay history to external harnesses" });
      expect(toggle.getAttribute("aria-checked")).toBe("false");
      for (const enabled of [true, false]) {
        fireEvent.click(view.getByRole("switch", { name: "Replay history to external harnesses" }));
        const save = view.getByRole("button", { name: "Save settings" });
        await waitFor(() => expect(save.hasAttribute("disabled")).toBe(false));
        fireEvent.click(save);
        await waitFor(async () => {
          const code = (await connection.client.sessionTypes.list({})).items[0]!.code;
          const config = (await connection.client.sessionTypes.settings.get({ code })).settings?.config as { operations?: { compaction?: { operations?: { context?: { options?: { replay_history?: boolean } } } } } } | undefined;
          expect(config?.operations?.compaction?.operations?.context?.options?.replay_history).toBe(enabled);
        });
        await waitFor(() => expect(view.getByRole("button", { name: "Save settings" }).hasAttribute("disabled")).toBe(false));
        expect(view.getByRole("switch", { name: "Replay history to external harnesses" }).getAttribute("aria-checked")).toBe(String(enabled));
      }
    });

    test("the token trigger replaces the percentage, and Save waits for the number", async () => {
      const { view } = open(COMPACTION_VIEW);
      const compaction = await waitFor(() => view.getByRole("region", { name: "Compaction" }));
      await choosePopupOption(within(compaction).getByRole("combobox", { name: "Compaction trigger" }), "Every set number of tokens");
      const box = await waitFor(() => within(compaction).getByRole("textbox", { name: "Compact every (tokens)" }));
      expect(within(compaction).queryByRole("textbox", { name: "Compact at (% of window)" })).toBeNull();
      const save = view.getByRole("button", { name: "Save settings" });
      await waitFor(() => expect(save.hasAttribute("disabled")).toBe(true));
      fireEvent.change(box, { target: { value: "40000" } });
      await waitFor(() => expect(save.hasAttribute("disabled")).toBe(false));
    });

    test("the search finds a setting of another view, and says when nothing matches", async () => {
      const { view } = open("#/settings?tab=types");
      await waitFor(() => view.getByRole("region", { name: "Limits" }));
      const box = view.getByLabelText("Search session settings");
      fireEvent.change(box, { target: { value: "compact at" } });
      await waitFor(() => view.getByText("Compact at (% of window)"));
      expect(view.queryByText("Remember facts")).toBeNull();
      fireEvent.change(box, { target: { value: "zzzzqq" } });
      await waitFor(() => view.getByText("No setting matches your search."));
      fireEvent.keyDown(box, { key: "Escape" });
      await waitFor(() => view.getByRole("region", { name: "Limits" }));
    });

    test("the Summaries tab holds the commit message settings", async () => {
      const { view } = open("#/settings?tab=types&view=summaries");
      await waitFor(() => expect(view.container.querySelector("[data-slot=operation-override][data-operation='summaries.commit']")).not.toBeNull());
    });

    test("the Summaries tab does not repeat the compaction options", async () => {
      const { view } = open("#/settings?tab=types&view=summaries");
      await waitFor(() => expect(view.container.querySelector("[data-slot=operation-card][data-aspect=summaries]")).not.toBeNull());
      const card = view.container.querySelector("[data-slot=operation-card][data-aspect=summaries]") as HTMLElement;
      for (const label of ["Summarize over tokens", "Over ratio", "Keep recent turns", "Keep recent batches"]) {
        expect(within(card).queryByText(label)).toBeNull();
      }
    });

    test("Save sits in a footer that stays at the bottom of the page, on every settings tab", async () => {
      for (const hash of ["#/settings?tab=types", COMPACTION_VIEW, "#/settings?tab=types&view=title"]) {
        const { view } = open(hash);
        const save = await waitFor(() => view.getByRole("button", { name: "Save settings" }));
        expect(save.closest("[data-slot=settings-footer]")?.className).toContain("sticky");
        cleanup();
      }
    });

    test("the session type and its history are in the header, and the history opens in a modal", async () => {
      const { view } = open("#/settings?tab=types");
      await waitFor(() => view.getByRole("button", { name: "Save settings" }));
      const bar = header(view.container);
      expect(within(bar).getByRole("combobox", { name: "Session type" })).toBeTruthy();
      expect(view.container.querySelector("[data-slot=settings-category][aria-label=\"Session type\"]")).toBeNull();
      fireEvent.click(within(bar).getByRole("button", { name: "History" }));
      await waitFor(() => within(document.body).getByRole("dialog"));
    });

    test("General has Default approval mode with the three modes, Always ask by default, and saves the pick for the type", async () => {
      const { view, connection } = open("#/settings?tab=types");
      const approvals = await waitFor(() => view.getByRole("region", { name: "Approvals" }));
      const mode = within(approvals).getByRole("combobox", { name: "Default approval mode" });
      expect(mode.textContent).toContain("Always ask");
      fireEvent.click(mode);
      const options = await waitFor(() => within(document.body).getAllByRole("option"));
      expect(options.map((option) => option.textContent?.replace(/ \(default\)$/, ""))).toEqual(["Always ask", "Auto decide", "Full access"]);
      await choosePopupOption(mode, "Full access");
      await waitFor(() => expect(within(approvals).getByRole("combobox", { name: "Default approval mode" }).textContent).toContain("Full access"));
      fireEvent.click(view.getByRole("button", { name: "Save settings" }));
      await waitFor(async () => {
        const code = (await connection.client.sessionTypes.list({})).items[0]!.code;
        const config = (await connection.client.sessionTypes.settings.get({ code })).settings?.config as { agent?: { permissions?: { mode?: string } } } | undefined;
        expect(config?.agent?.permissions?.mode).toBe("bypass_permissions");
      });
    });

    test("YAML swaps the page for one editor of the type's settings, and a text that does not parse stops Save", async () => {
      const { view } = open("#/settings?tab=types");
      await waitFor(() => view.getByRole("button", { name: "Save settings" }));
      fireEvent.click(within(header(view.container)).getByRole("button", { name: "YAML" }));
      const box = await waitFor(() => view.getByLabelText("Settings (YAML)"));
      expect(view.queryByRole("region", { name: "Limits" })).toBeNull();
      replaceEditorText(box, "limits: [unclosed");
      await waitFor(() => expect(view.getByRole("button", { name: "Save settings" }).hasAttribute("disabled")).toBe(true));
      replaceEditorText(box, "limits:\n  max_steps: 7\n");
      await waitFor(() => expect(view.getByRole("button", { name: "Save settings" }).hasAttribute("disabled")).toBe(false));
      fireEvent.click(within(header(view.container)).getByRole("button", { name: "YAML" }));
      await waitFor(() => view.getByRole("region", { name: "Limits" }));
    });
  });
}
