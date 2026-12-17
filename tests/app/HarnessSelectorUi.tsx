import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { HARNESS_HINT } from "@agent-harness/app/features/sessions/HarnessChoices";

import { body, chat } from "./ComposerUi";
import { cleanup, fireEvent, waitFor, waitUntilGone, within } from "./Dom";

// The composer's Harness selector on the demo world: its menu, the layer key it writes, and the model list under a harness. The pure rules are in HarnessSelectorModel.test.ts.

const trigger = (form: ReturnType<typeof within>) => form.getByRole("button", { name: "Choose harness" });
const layerOf = async (client: Awaited<ReturnType<typeof chat>>["client"], sessionId: string) => (await client.sessions.settings.get({ sessionId })).settings.config as Record<string, unknown>;

async function openMenu(form: ReturnType<typeof within>): Promise<HTMLElement> {
  fireEvent.click(trigger(form));
  const menu = await waitFor(() => body().getByRole("menu"));
  // the rows come with `harnesses.status`
  await waitFor(() => expect(within(menu).getAllByRole("menuitemradio").length).toBe(5));
  return menu;
}

export function harnessSelectorTests(): void {
  beforeEach(() => {
    window.location.hash = "";
  });
  afterEach(cleanup);

  describe("the harness selector", () => {
    test("it lists the default and the four harnesses; only the ready one is enabled, the others say why", async () => {
      const ui = await chat(false);
      const menu = await openMenu(ui.form);
      const rows = within(menu).getAllByRole("menuitemradio");
      expect(rows.map((row) => [row.getAttribute("data-harness"), row.getAttribute("aria-disabled") === "true" || row.hasAttribute("data-disabled")])).toEqual([["", false], ["claude_code", false], ["codex", true], ["grok", true], ["antigravity", true]]);
      expect(within(menu).getAllByText(HARNESS_HINT).length).toBe(1);
    });

    test("choosing a ready harness writes the layer key, and the default removes it", async () => {
      const ui = await chat(false);
      const menu = await openMenu(ui.form);
      fireEvent.click(within(menu).getByRole("menuitemradio", { name: /Claude Code/ }));
      await waitFor(async () => expect((await layerOf(ui.client, ui.sessionId))["harness"]).toBe("claude_code"));
      await waitUntilGone(() => body().queryByRole("menu"));
      await waitFor(() => expect(trigger(ui.form).getAttribute("data-choice")).toBe("claude_code"));
      const again = await openMenu(ui.form);
      fireEvent.click(within(again).getByRole("menuitemradio", { name: /Session type default/ }));
      await waitFor(async () => expect((await layerOf(ui.client, ui.sessionId))["harness"]).toBeUndefined());
    });

    test("with a harness chosen the model list holds only that harness's models, in one group", async () => {
      const ui = await chat(false);
      const menu = await openMenu(ui.form);
      fireEvent.click(within(menu).getByRole("menuitemradio", { name: /Claude Code/ }));
      await waitFor(() => expect(trigger(ui.form).getAttribute("data-choice")).toBe("claude_code"));
      await waitFor(async () => expect((await layerOf(ui.client, ui.sessionId))["harness"]).toBe("claude_code"));
      fireEvent.click(ui.form.getByRole("button", { name: "Choose model" }));
      const popover = await waitFor(() => body().getByLabelText("Search models"));
      const list = popover.closest("[data-slot=popover-content]") as HTMLElement;
      await waitFor(() => expect(within(list).getByRole("button", { name: "Opus" })).toBeTruthy());
      expect(within(list).getByRole("button", { name: "Sonnet" })).toBeTruthy();
      expect(within(list).getByRole("button", { name: "Haiku" })).toBeTruthy();
      expect(within(list).queryByRole("button", { name: /Claude Sonnet 5\.5/ })).toBeNull();
    });
  });
}
