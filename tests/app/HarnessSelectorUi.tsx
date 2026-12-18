import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";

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
  await waitFor(() => expect(section.querySelectorAll("[data-chip]").length).toBe(5));
  return { popover, section };
}

const option = (section: HTMLElement, value: string) => section.querySelector<HTMLElement>(`[data-chip="${value}"]`)!;

export function harnessSelectorTests(): void {
  beforeEach(() => {
    window.location.hash = "";
  });
  afterEach(cleanup);

  describe("the harness section of the model popover", () => {
    test("Codex reasoning defaults and slider choices are saved with the model", async () => {
      const demo = createDemoBackend({ validate: true });
      await demo.client.harnesses.signIn({ harnessId: "codex" });
      spyOn(demo.client.harnesses, "models").mockResolvedValue({ harnesses: [{ harnessId: "codex", state: "ready", source: "app_server", probeId: 2, models: [{ id: "native-one", name: "Native one", isDefault: true, reasoning: { supportedEfforts: ["low", "medium", "high", "xhigh", "max", "ultra", "persistent"], defaultEffort: "medium" } }] }] });
      const ui = await chat(false, [], { connection: { mode: "demo", client: demo.client, label: "Demo", dispose: () => demo.client.close() } });
      const { popover, section } = await openSection(ui.form);
      fireEvent.click(option(section, "codex"));
      await waitFor(async () => expect((await ui.client.sessions.get({ sessionId: ui.sessionId })).session.labels.reasoning).toBe("medium"));
      const slider = within(popover).getByLabelText("Reasoning level");
      expect(slider.getAttribute("aria-disabled")).not.toBe("true");
      expect(popover.textContent).not.toContain("Reasoning levels unknown.");
      fireEvent.keyDown(slider, { key: "End" });
      await waitFor(async () => expect((await ui.client.sessions.get({ sessionId: ui.sessionId })).session.labels.reasoning).toBe("persistent"));
      expect(popover.textContent).toContain("Persistent");
    });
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
      const rows = [...section.querySelectorAll<HTMLElement>("[data-chip]")];
      expect(rows.map((row) => [row.getAttribute("data-chip"), row.hasAttribute("data-disabled")])).toEqual([["builtin", false], ["claude_code", false], ["codex", true], ["grok", true], ["antigravity", true]]);
      expect(rows[0]?.textContent).toContain("agha");
      expect(section.textContent).not.toContain("Default");
      expect(option(section, "codex").getAttribute("aria-disabled")).toBe("true");
    });

    test("the harness and its default marker appear only inside the selector", async () => {
      const ui = await chat(false);
      const { section } = await openSection(ui.form);
      expect(within(section).getByText("agha", { selector: "[data-slot=harness-name]" })).toBeTruthy();
      expect(section.querySelector("[data-slot=default-mark]")).toBeTruthy();
      expect(modelButton(ui.form).textContent).not.toContain("agha");
      expect(modelButton(ui.form).querySelector("[data-slot=default-mark]")).toBeNull();
    });

    test("choosing a ready harness writes the layer key, and agha removes it", async () => {
      const ui = await chat(false);
      const { section } = await openSection(ui.form);
      fireEvent.click(option(section, "claude_code"));
      await waitFor(async () => expect((await layerOf(ui.client, ui.sessionId))["harness"]).toBe("claude_code"));
      await waitFor(() => expect(section.querySelector("[data-slot=harness-name]")?.textContent).toBe("Claude Code"));
      await waitFor(async () => expect((await ui.client.sessions.get({ sessionId: ui.sessionId })).session.labels.model).toBe("sonnet"));
      fireEvent.click(option(section, "builtin"));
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
