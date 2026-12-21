import { afterEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";

import { cleanup, fireEvent, render, waitFor, within } from "./Dom";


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
      fireEvent.click(within(bar).getByRole("button", { name: "Operations" }));
      await waitFor(() => view.getByText("Operations model"));
    });

    test("the compaction switch is saved as the session override and leaves per-turn summaries alone", async () => {
      const { view, connection } = open(COMPACTION_VIEW);
      const compaction = await waitFor(() => view.getByRole("region", { name: "Compaction" }));
      const toggle = within(compaction).getByRole("switch", { name: "Compact context automatically" });
      fireEvent.click(toggle);
      fireEvent.click(view.getByRole("button", { name: "Save settings" }));
      await waitFor(async () => {
        const types = await connection.client.sessionTypes.list({});
        const code = types.items[0]!.code;
        const config = (await connection.client.sessionTypes.settings.get({ code })).settings?.config as { operations?: { summaries?: { operations?: Record<string, { enabled?: boolean }> } } } | undefined;
        expect(config?.operations?.summaries?.operations?.["session"]?.enabled).toBeDefined();
        expect(config?.operations?.summaries?.operations?.["turn"]).toBeUndefined();
      });
    });

    test("the search finds a setting of another view, and says when nothing matches", async () => {
      const { view } = open("#/settings?tab=types");
      await waitFor(() => view.getByRole("region", { name: "Limits" }));
      const box = view.getByLabelText("Search session settings");
      fireEvent.change(box, { target: { value: "compact above" } });
      await waitFor(() => view.getByText("Compact above (tokens)"));
      expect(view.queryByText("Remember facts")).toBeNull();
      fireEvent.change(box, { target: { value: "zzzzqq" } });
      await waitFor(() => view.getByText("No setting matches your search."));
      fireEvent.keyDown(box, { key: "Escape" });
      await waitFor(() => view.getByRole("region", { name: "Limits" }));
    });

    test("the Operations summaries card no longer repeats the compaction options", async () => {
      const { view } = open("#/settings?tab=types&view=operations");
      await waitFor(() => expect(view.container.querySelector("[data-slot=operation-card][data-aspect=summaries]")).not.toBeNull());
      const card = view.container.querySelector("[data-slot=operation-card][data-aspect=summaries]") as HTMLElement;
      for (const label of ["Summarize over tokens", "Over ratio", "Keep recent turns", "Keep recent batches"]) {
        expect(within(card).queryByText(label)).toBeNull();
      }
    });
  });
}
