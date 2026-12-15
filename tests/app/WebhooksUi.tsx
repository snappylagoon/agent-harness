import { afterEach, describe, expect, test } from "bun:test";

import { App } from "@agent-harness/app/App";
import type { Connection } from "@agent-harness/app/connection/Connect";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";

import { cleanup, fireEvent, render, waitFor, within } from "./Dom";

// The Webhooks tab of the settings screen in the DOM, on the demo world: add shows the secret once, Test, the delivery history, the toggle and Delete.
// Registered by `Ui.test.tsx`.

const connect = (): Connection => {
  const demo = createDemoBackend({ validate: true });
  return { mode: "demo", client: demo.client, label: "Demo data (in memory)", dispose: () => demo.client.close() };
};

const URL = "https://example.com/hook";

// By label with a plain query: `getByRole` computes accessibility for every node and is very slow in happy-dom.
const control = (within: HTMLElement, label: string): HTMLElement => within.querySelector<HTMLElement>(`[aria-label="${label}"]`)!;

async function openWebhooks() {
  window.location.hash = "#/settings";
  const view = render(<App connection={connect()} />);
  fireEvent.click(await waitFor(() => view.getByRole("tab", { name: "Webhooks" })));
  const region = await waitFor(() => view.getByRole("region", { name: "Webhooks" }));
  return { region, row: (): HTMLElement | null => region.querySelector("[data-webhook]") };
}

async function addOne(region: HTMLElement) {
  fireEvent.change(within(region).getByLabelText("URL"), { target: { value: URL } });
  fireEvent.change(within(region).getByLabelText("Event types"), { target: { value: "turn.*, job.**" } });
  fireEvent.click(within(region).getByRole("button", { name: "Add webhook" }));
  return await waitFor(() => within(region).getByRole("status", { name: "Signing secret" }));
}

export function webhooksTests(): void {
  describe("the Webhooks tab", () => {
    afterEach(() => {
      cleanup();
      window.localStorage.clear();
    });

    test("add lists the webhook and shows the secret until it is dismissed", async () => {
      const ui = await openWebhooks();
      expect(within(ui.region).getByText(/No webhook yet/)).toBeTruthy();
      const box = await addOne(ui.region);
      expect(box.querySelector("[data-secret]")!.textContent).toMatch(/^whsec_/);
      await waitFor(() => expect(ui.row()).not.toBeNull());
      expect(within(ui.row()!).getByText(URL)).toBeTruthy();
      fireEvent.click(within(box).getByRole("button", { name: "Dismiss the secret" }));
      await waitFor(() => expect(within(ui.region).queryByRole("status", { name: "Signing secret" })).toBeNull());
    });

    test("Test makes a delivery; the switch turns it off; Delete removes it", async () => {
      const ui = await openWebhooks();
      await addOne(ui.region);
      const row = await waitFor(() => ui.row()!);
      fireEvent.click(control(row, `Test ${URL}`));
      fireEvent.click(control(row, `Enabled ${URL}`));
      await waitFor(() => expect(ui.row()!.getAttribute("data-enabled")).toBe("false"));
      fireEvent.click(control(ui.row()!, `Delete ${URL}`));
      await waitFor(() => expect(ui.row() === null).toBe(true));
    });

    test.each(["List view", "Grid view"])("%s: a click on the row opens its detail with the deliveries; the switch and Test do not", async (view) => {
      const ui = await openWebhooks();
      await addOne(ui.region);
      fireEvent.click(within(ui.region).getByRole("button", { name: view }));
      const row = await waitFor(() => ui.row()!);
      expect(ui.region.querySelector("[data-slot=scroll-pages]")!.className).toContain("[data-slot=table-header]_th]:sticky");
      fireEvent.click(control(row, `Enabled ${URL}`));
      fireEvent.click(control(row, `Test ${URL}`));
      expect(document.body.querySelector("[data-slot=detail-dialog]")).toBeNull();
      fireEvent.click(row.querySelector("code, p, td:nth-child(3)") ?? row);
      const dialog = await waitFor(() => within(document.body).getByRole("dialog", { name: URL }));
      expect(within(dialog).getByText("Secret reference")).toBeTruthy();
      expect(within(dialog).getByText("secret:db:", { exact: false })).toBeTruthy();
      await waitFor(() => expect(dialog.querySelector("[data-delivery]") !== null).toBe(true));
    });
  });
}
