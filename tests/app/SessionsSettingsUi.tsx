import { afterEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";

import { cleanup, fireEvent, render, waitFor, within } from "./Dom";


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

    test("Memory & Compaction lists compaction and memory, and none of the general sections", async () => {
      const { view } = open(MEMORY_VIEW);
      await waitFor(() => view.getByRole("region", { name: "Compaction" }));
      expect(view.getByRole("region", { name: "Memory" })).toBeTruthy();
      expect(view.queryByRole("region", { name: "Limits" })).toBeNull();
      expect(view.queryByRole("region", { name: "Approvals" })).toBeNull();
      expect(header(view.container).textContent).toContain("Memory & Compaction");
    });

    test("the header stays on top and says where you are, in every view", async () => {
      const { view } = open(MEMORY_VIEW);
      await waitFor(() => view.getByRole("region", { name: "Compaction" }));
      const bar = header(view.container);
      expect(bar.className).toContain("sticky");
      expect(within(bar).getByRole("navigation", { name: "Where you are" }).textContent).toBe("Settings/Sessions/Memory & Compaction");
      fireEvent.click(within(bar).getByRole("button", { name: "Operations" }));
      await waitFor(() => expect(header(view.container).querySelector("[data-slot=sessions-header-title]")?.textContent).toBe("Operations"));
    });

    test("the compaction switch is saved as the session override and leaves per-turn summaries alone", async () => {
      const { view, connection } = open(MEMORY_VIEW);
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
      expect(header(view.container).querySelector("[data-slot=sessions-header-title]")?.textContent).toBe("Search results");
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
