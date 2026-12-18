import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { body, chat } from "./ComposerUi";
import { cleanup, fireEvent, waitFor, within } from "./Dom";

// The Harness section of the model popover on the demo world: where it sits, its options, the layer key it writes, and the model list under a harness. The pure rules are in HarnessSelectorModel.test.ts.

const modelButton = (form: ReturnType<typeof within>) => form.getByRole("button", { name: "Choose model" });
const layerOf = async (client: Awaited<ReturnType<typeof chat>>["client"], sessionId: string) => (await client.sessions.settings.get({ sessionId })).settings.config as Record<string, unknown>;

async function openSection(form: ReturnType<typeof within>): Promise<{ popover: HTMLElement; section: HTMLElement }> {
  fireEvent.click(modelButton(form));
  const popover = (await waitFor(() => body().getByLabelText("Search models"))).closest("[data-slot=popover-content]") as HTMLElement;
  const section = within(popover).getByRole("region", { name: "Harness" });
  // the rows come with `harnesses.status`
  await waitFor(() => expect(within(section).getAllByRole("radio").length).toBe(5));
  return { popover, section };
}

const option = (section: HTMLElement, value: string) => section.querySelector<HTMLElement>(`[data-harness="${value}"]`)!;

export function harnessSelectorTests(): void {
  beforeEach(() => {
    window.location.hash = "";
  });
  afterEach(cleanup);

  describe("the harness section of the model popover", () => {
    test("the composer footer has no harness dropdown", async () => {
      const ui = await chat(false);
      expect(ui.form.queryByRole("button", { name: "Choose harness" })).toBeNull();
    });

    test("the section sits between the model list and the Reasoning section", async () => {
      const ui = await chat(false);
      const { popover, section } = await openSection(ui.form);
      const reasoning = within(popover).getByRole("region", { name: "Reasoning" });
      expect(section.compareDocumentPosition(reasoning) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
      expect(within(popover).getByLabelText("Search models").compareDocumentPosition(section) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    });

    test("it lists agha and the four harnesses; only the ready one is enabled, the others say why", async () => {
      const ui = await chat(false);
      const { section } = await openSection(ui.form);
      const rows = within(section).getAllByRole("radio");
      expect(rows.map((row) => [row.getAttribute("data-harness"), row.hasAttribute("data-disabled")])).toEqual([["", false], ["claude_code", false], ["codex", true], ["grok", true], ["antigravity", true]]);
      expect(rows[0]?.textContent).toContain("agha");
      expect(section.textContent).not.toContain("Default");
      expect(within(section).getAllByRole("radio", { name: /Codex/ })[0]?.getAttribute("aria-disabled")).toBe("true");
    });

    test("the selected harness is shown by name, agha with the soft D marker", async () => {
      const ui = await chat(false);
      const { section } = await openSection(ui.form);
      expect(within(section).getByText("agha", { selector: "[data-slot=harness-name]" })).toBeTruthy();
      expect(section.querySelector("[data-slot=default-mark]")).toBeTruthy();
      expect(modelButton(ui.form).querySelector("[data-slot=harness-suffix]")?.textContent).toContain("agha");
    });

    test("choosing a ready harness writes the layer key, and agha removes it", async () => {
      const ui = await chat(false);
      const { section } = await openSection(ui.form);
      fireEvent.click(option(section, "claude_code"));
      await waitFor(async () => expect((await layerOf(ui.client, ui.sessionId))["harness"]).toBe("claude_code"));
      await waitFor(() => expect(modelButton(ui.form).querySelector("[data-slot=harness-suffix]")?.textContent).toContain("Claude Code"));
      fireEvent.click(option(section, ""));
      await waitFor(async () => expect((await layerOf(ui.client, ui.sessionId))["harness"]).toBeUndefined());
    });

    test("a disabled harness does not write the layer key", async () => {
      const ui = await chat(false);
      const { section } = await openSection(ui.form);
      fireEvent.click(option(section, "codex"));
      expect((await layerOf(ui.client, ui.sessionId))["harness"]).toBeUndefined();
    });

    test("with a harness chosen the model list holds only that harness's models, in one group", async () => {
      const ui = await chat(false);
      const { popover, section } = await openSection(ui.form);
      fireEvent.click(option(section, "claude_code"));
      await waitFor(async () => expect((await layerOf(ui.client, ui.sessionId))["harness"]).toBe("claude_code"));
      await waitFor(() => expect(within(popover).getByRole("button", { name: "Opus" })).toBeTruthy());
      expect(within(popover).getByRole("button", { name: "Sonnet" })).toBeTruthy();
      expect(within(popover).getByRole("button", { name: "Haiku" })).toBeTruthy();
      expect(within(popover).queryByRole("button", { name: /Claude Sonnet 5\.5/ })).toBeNull();
    });
  });
}
