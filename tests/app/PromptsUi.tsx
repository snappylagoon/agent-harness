import { afterEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { DEMO_PROMPT_IDS } from "@agent-harness/app/lib/Wire";

import { cleanup, fireEvent, render, waitFor, within } from "./Dom";


/** The prompts of one operation live on that operation's tab: Title, Decisions or Memory. */
async function openPrompts(tab: "title" | "decisions" | "memory" = "title") {
  const demo = createDemoBackend({ validate: true });
  const updates: Record<string, unknown>[] = [];
  const update = demo.client.sessionTypes.settings.update.bind(demo.client.sessionTypes.settings);
  demo.client.sessionTypes.settings.update = ((params: Record<string, unknown>) => {
    updates.push(params);
    return update(params as never);
  }) as never;
  const connection: Connection = { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
  window.location.hash = `#/settings?tab=types&view=${tab}`;
  const view = render(<App connection={connection} />);
  await waitFor(() => view.getByRole("group", { name: `${tab[0]!.toUpperCase()}${tab.slice(1)} prompts`, hidden: true }));
  const row = (label: string): HTMLElement => within(view.container).getByText(label, { selector: "span.text-sm" }).closest<HTMLElement>("[data-slot=settings-row]")!;
  const dialog = async (): Promise<HTMLElement> => await waitFor(() => within(document.body).getByRole("dialog"));
  const editor = async (): Promise<HTMLTextAreaElement> => (await waitFor(() => within(document.body).getByLabelText(/^(File|Text)$/))) as HTMLTextAreaElement;
  const button = (name: string): HTMLButtonElement => within(document.body).getByRole("button", { name }) as HTMLButtonElement;
  return { view, row, dialog, editor, button, updates };
}

const sourceIn = (row: HTMLElement): string | null => row.querySelector("[data-slot=prompt-source]")!.textContent;

export function promptsTests(): void {
  describe("the prompt rows of the operation cards", () => {
    afterEach(() => {
      cleanup();
      window.localStorage.clear();
    });

    test("each row says where its text comes from: Built-in, or Global file refused for a hand-edited file the host would not take", async () => {
      const title = await openPrompts();
      expect(sourceIn(title.row("Title generate"))).toBe("Built-in");
      cleanup();
      const decisions = await openPrompts("decisions");
      expect(sourceIn(decisions.row("Decisions decide"))).toBe("Global file refused");
    });

    test("a prompt row offers both Edit for this type and Edit globally", async () => {
      const ui = await openPrompts("memory");
      expect(within(ui.row("Memory resolve")).getByRole("button", { name: /for this type/ })).toBeTruthy();
      expect(within(ui.row("Memory resolve")).getByRole("button", { name: /globally/ })).toBeTruthy();
    });

    test("global: text the check refuses shows why and cannot be saved; a good save makes the row Global file, the diff shows it and Reset undoes it", async () => {
      const ui = await openPrompts();
      fireEvent.click(within(ui.row("Title generate")).getByRole("button", { name: "Edit Title generate globally" }));
      const dialog = await ui.dialog();
      expect(within(dialog).getByText(/Saved immediately/)).toBeTruthy();
      const text = await ui.editor();
      fireEvent.change(text, { target: { value: text.value.replace("Title Case", "Title Case $nope") } });
      await waitFor(() => within(dialog).getByText("Used but not declared: $nope."));
      expect(ui.button("Save").disabled).toBe(true);
      const header = text.value.slice(0, text.value.indexOf("\n---", 4) + 5);
      fireEvent.click(ui.button("Form"));
      const body = await ui.editor();
      expect(body.value.startsWith("---")).toBe(false);
      fireEvent.change(body, { target: { value: body.value.replace(" $nope", "").replace("Title Case", "Sentence case") } });
      fireEvent.click(ui.button("YAML"));
      expect((await ui.editor()).value.startsWith(header)).toBe(true);
      await waitFor(() => expect(ui.button("Save").disabled).toBe(false));
      fireEvent.click(ui.button("Save"));
      await waitFor(() => expect(sourceIn(ui.row("Title generate"))).toBe("Global file"));
      fireEvent.click(ui.button("Diff"));
      await waitFor(() => within(dialog).getByRole("region", { name: "Changes from built-in to current" }));
      fireEvent.click(ui.button("Reset"));
      fireEvent.click(within(await waitFor(() => within(document.body).getByRole("alertdialog"))).getByRole("button", { name: "Reset" }));
      await waitFor(() => expect(sourceIn(ui.row("Title generate"))).toBe("Built-in"));
    });

    test("a refused global file shows its reason in the editor", async () => {
      const ui = await openPrompts("decisions");
      fireEvent.click(within(ui.row("Decisions decide")).getByRole("button", { name: "Edit Decisions decide globally" }));
      await waitFor(() => within(document.body).getByText("Used but not declared: $limit.", { selector: "[data-slot=alert-description]" }));
      expect((await ui.editor()).value).toContain("$limit");
    });

    test("for this type: the text goes into the draft as an object, is saved by Save settings, and Reset to inherited takes it out of the draft", async () => {
      const ui = await openPrompts();
      fireEvent.click(within(ui.row("Title generate")).getByRole("button", { name: "Edit Title generate for this type" }));
      const text = await ui.editor();
      expect(text.value).toContain("$max_words");
      fireEvent.change(text, { target: { value: "Name it in $max_words words.$language_rule" } });
      fireEvent.click(ui.button("YAML"));
      expect(within(await ui.dialog()).getByLabelText("Operation prompt YAML").textContent).toContain("Name it in $max_words words.$language_rule");
      fireEvent.click(ui.button("Use for this type"));
      await waitFor(() => expect(sourceIn(ui.row("Title generate"))).toBe("Set for this type"));
      fireEvent.click(ui.view.getByRole("button", { name: "Save settings" }));
      await waitFor(() => expect(ui.updates.length).toBe(1));
      const prompt = ((ui.updates[0]!["config"] as any).operations.title.prompt) as { template: string; parameters: { name: string }[] };
      expect([prompt.template, prompt.parameters.map((one) => one.name)]).toEqual(["Name it in $max_words words.$language_rule", ["max_words", "language_rule"]]);
      fireEvent.click(within(ui.row("Title generate")).getByRole("button", { name: "Edit Title generate for this type" }));
      await ui.editor();
      fireEvent.click(ui.button("Reset to inherited"));
      await waitFor(() => expect(sourceIn(ui.row("Title generate"))).toBe("Built-in"));
    });

    test("for this type: text that leaves out a parameter shows why and cannot be used", async () => {
      const ui = await openPrompts();
      fireEvent.click(within(ui.row("Title generate")).getByRole("button", { name: "Edit Title generate for this type" }));
      fireEvent.change(await ui.editor(), { target: { value: "No parameters here." } });
      await waitFor(() => within(document.body).getByText("The built-in prompt declares $max_words, $language_rule: use it."));
      expect(ui.button("Use for this type").disabled).toBe(true);
    });
  });
}
