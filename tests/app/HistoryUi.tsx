import { afterEach, describe, expect, test } from "bun:test";
import axe from "axe-core";

import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { HistoryPanel } from "@agent-harness/app/features/history/HistoryPanel";
import type { HistoryRow } from "@agent-harness/app/features/history/History";
import { useDocumentSource } from "@agent-harness/app/features/history/useVersions";
import { DEMO_PROMPT_ID } from "@agent-harness/app/lib/Wire";

import { cleanup, fireEvent, render, waitFor, waitUntilGone, within } from "./Dom";

// The history panel (list, compare, restore dialog) in the DOM, on the demo world: a prompt saved three times. Registered by `Ui.test.tsx`.

async function mount(disabledReason?: (row: HistoryRow) => string | null) {
  const demo = createDemoBackend({ validate: true });
  const base = (await demo.client.prompts.get({ id: DEMO_PROMPT_ID })).fileText;
  const save = (text: string) => demo.client.prompts.set({ id: DEMO_PROMPT_ID, text });
  await save(base);
  await save(base.replace("Aim for about", "Aim for roughly"));
  await save(base.replace("Aim for about", "Try to aim for about"));
  const restores: Record<string, unknown>[] = [];
  const restore = demo.client.versions.restore.bind(demo.client.versions);
  demo.client.versions.restore = ((params: Record<string, unknown>) => {
    restores.push(params);
    return restore(params as never);
  }) as never;
  function Host() {
    const source = useDocumentSource("prompt", DEMO_PROMPT_ID);
    return <HistoryPanel source={source} disabledReason={disabledReason} />;
  }
  render(
    <ClientProvider value={{ client: demo.client, mode: "demo", label: "t" }}>
      <QueryClientProvider client={createQueryClient()}>
        <Host />
      </QueryClientProvider>
    </ClientProvider>,
  );
  const body = within(document.body);
  await waitFor(() => body.getByRole("list", { name: "Versions" }));
  return {
    demo,
    restores,
    body,
    base,
    pick: (version: number) => fireEvent.click(body.getByRole("checkbox", { name: `Select version ${version}` })),
    openRestore: async (version: number) => {
      fireEvent.click(body.getByRole("button", { name: `Restore version ${version}` }));
      return await waitFor(() => body.getByRole("alertdialog"));
    },
  };
}

export function historyTests(): void {
  describe("version history panel", () => {
    afterEach(() => cleanup());

    test("two versions: the compare shows the server's hunks, and the layout toggles", async () => {
      const ui = await mount();
      ui.pick(1);
      ui.pick(3);
      const region = await waitFor(() => ui.body.getByRole("region", { name: "Changes from v1 to v3" }));
      await waitFor(() => within(region).getByRole("region", { name: /^Text of/ }));
      expect(region.textContent).toContain("Try to aim for about");
      fireEvent.click(within(region).getByRole("button", { name: "Side by side" }));
      expect(within(region).getByRole("button", { name: "Side by side" }).getAttribute("aria-pressed")).toBe("true");
    });

    test("one version is compared with the current one", async () => {
      const ui = await mount();
      ui.pick(2);
      await waitFor(() => ui.body.getByRole("region", { name: "Changes from v2 to current" }));
    });

    test("restore passes the newest version as expectedVersion and closes on success", async () => {
      const ui = await mount();
      const dialog = await ui.openRestore(1);
      fireEvent.change(within(dialog).getByLabelText("Note (optional)"), { target: { value: "back to the first" } });
      fireEvent.click(await waitFor(() => within(dialog).getByRole("button", { name: "Restore" })));
      await waitFor(() => expect(ui.restores).toHaveLength(1));
      expect(ui.restores[0]).toEqual({ kind: "prompt", key: DEMO_PROMPT_ID, version: "1", expectedVersion: 3, note: "back to the first" });
      await waitUntilGone(() => ui.body.queryByRole("alertdialog"));
      await waitFor(() => ui.body.getByRole("button", { name: "Restore version 4" }));
    });

    test("a stale version shows the host's refusal in the dialog and keeps it open", async () => {
      const ui = await mount();
      const dialog = await ui.openRestore(1);
      await ui.demo.client.prompts.set({ id: DEMO_PROMPT_ID, text: ui.base.replace("Aim for about", "Aim near") }); // another writer: v4
      fireEvent.click(await waitFor(() => within(dialog).getByRole("button", { name: "Restore" })));
      const alert = await waitFor(() => within(dialog).getByRole("alert"));
      expect(alert.textContent).toContain("(version_conflict)");
      expect(ui.body.getByRole("alertdialog")).toBeTruthy();
    });

    test("a reason from the host disables restore and says why", async () => {
      const ui = await mount((one) => (one.version === 1 ? "A stdio server cannot be restored" : null));
      const dialog = await ui.openRestore(1);
      expect((within(dialog).getByRole("button", { name: "Restore" }) as HTMLButtonElement).disabled).toBe(true);
      expect(dialog.textContent).toContain("A stdio server cannot be restored");
    });

    test("no accessibility violation in the list with a compare, nor in the dialog", async () => {
      const ui = await mount();
      ui.pick(1);
      await waitFor(() => ui.body.getByRole("region", { name: "Changes from v1 to current" }));
      await waitFor(() => ui.body.getByRole("region", { name: /^Text of/ }));
      const rules = { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"], rules: { "color-contrast": { enabled: false } } };
      const list = await axe.run(document.body, rules);
      expect(list.violations.map((one) => `${one.id}: ${one.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
      const dialog = await ui.openRestore(2);
      await waitFor(() => within(dialog).getByRole("region", { name: "Changes from v2 to current" }));
      const open = await axe.run(dialog, rules);
      expect(open.violations.map((one) => `${one.id}: ${one.nodes.map((node) => node.target.join(" ")).join(" | ")}`)).toEqual([]);
    });
  });
}
