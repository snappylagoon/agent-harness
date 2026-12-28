import { afterEach, beforeAll, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { useState } from "react";

import { cleanup, fireEvent, quietActEnvironment, releaseDom, render, waitFor, waitUntilGone, within } from "./Dom";

import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { SidebarProvider } from "@/components/ui/sidebar";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { Composer } from "@agent-harness/app/features/chat/Composer";
import { busTiming } from "@agent-harness/app/features/events/useBusInvalidation";
import { queueTiming } from "@agent-harness/app/features/chat/useQueue";
import { setFlag } from "@agent-harness/app/features/settings/Flags";
import { TooltipGroup } from "@agent-harness/app/features/sidebar/Tip";
import { ThemeProvider } from "@agent-harness/app/features/theme/ThemeProvider";

quietActEnvironment();
releaseDom();

const disposals: Array<() => void> = [];
const savedQueue = { ...queueTiming };
const savedBus = { ...busTiming };
let urls: ReturnType<typeof spyOn>;
let created = 0;

beforeAll(async () => {
  await Promise.all([
    import("@agent-harness/app/features/chat/QueuePanel"),
    import("@agent-harness/app/features/chat/ComposerCodeMirror"),
  ]);
});

beforeEach(() => {
  busTiming.debounceMs = 20;
  queueTiming.renewMs = 40;
  setFlag("composerCodemirror", false);
  urls = spyOn(URL, "createObjectURL").mockImplementation(() => `blob:t${++created}`);
  spyOn(URL, "revokeObjectURL").mockImplementation(() => {});
});

afterEach(() => {
  cleanup();
  for (const dispose of disposals.splice(0)) dispose();
  Object.assign(queueTiming, savedQueue);
  Object.assign(busTiming, savedBus);
  urls.mockRestore();
});

const body = (): ReturnType<typeof within> => within(document.body);

async function openHeld(text: string) {
  const demo = createDemoBackend({ validate: true });
  const queries = createQueryClient();
  disposals.push(() => {
    queries.clear();
    demo.client.close();
  });
  const { session } = await demo.client.sessions.create({});
  const turn = (await demo.client.turns.start({ sessionId: session.id, message: "approve it" })).turn!;
  const held = demo.queue.hold(session.id, text);

  function Harness() {
    const [running] = useState(true);
    return (
      <QueryClientProvider client={queries}>
        <ClientProvider value={{ client: demo.client, mode: "demo", label: "Demo" }}>
          <ThemeProvider>
            <SidebarProvider>
              <TooltipGroup>
                <Composer sessionId={session.id} labels={session.labels} running={running} onSend={async () => {}} onStop={() => { void demo.client.turns.cancel({ sessionId: session.id, turnId: turn.id }); }} />
              </TooltipGroup>
            </SidebarProvider>
          </ThemeProvider>
        </ClientProvider>
      </QueryClientProvider>
    );
  }

  const view = render(<Harness />);
  const button = await waitFor(() => body().getByRole("button", { name: "Queued messages (1)" }), { timeout: 5000 });
  if (button.getAttribute("aria-expanded") === "false") fireEvent.click(button);
  const menu = await waitFor(() => body().getByRole("region", { name: "Queued messages" }));
  const row = await waitFor(() => within(menu).getByText(text).closest("[data-slot=queue-item]") as HTMLElement);
  return { demo, client: demo.client, queries, sessionId: session.id, view, button, menu, row, held };
}

describe("resolving a held queue delivery", () => {
  test("a held item hides normal actions and dismisses to an empty queue", async () => {
    const ui = await openHeld("uncertain correction");
    expect(within(ui.row).getByText("Delivery is uncertain: dismiss it or confirm a resend.")).toBeTruthy();
    expect(within(ui.row).queryByRole("button", { name: "Delete message" })).toBeNull();
    expect(within(ui.row).queryByRole("button", { name: "Steer message" })).toBeNull();
    expect(within(ui.row).queryByRole("button", { name: "Edit message" })).toBeNull();
    const listed = (await ui.client.turns.queue.list({ sessionId: ui.sessionId })).items[0]!;
    const delivery = ui.held.request["delivery"];
    if (typeof delivery !== "object" || delivery === null || !("attemptId" in delivery) || typeof delivery.attemptId !== "string") {
      throw new Error("the held delivery fixture has no string attemptId");
    }
    const attemptId = delivery.attemptId;
    expect(listed.delivery).toEqual({ state: "uncertain", attemptId, cause: "ambiguous_write" });
    expect(JSON.stringify(listed)).not.toContain("internal-owner");

    fireEvent.click(within(ui.row).getByRole("button", { name: "Dismiss uncertain message" }));
    await waitUntilGone(() => body().queryByRole("region", { name: "Queued messages" }));
    expect((await ui.client.turns.queue.list({ sessionId: ui.sessionId })).items).toEqual([]);
  });

  test("resend asks for an explicit duplicate confirmation and then queues an ordinary message", async () => {
    const ui = await openHeld("uncertain correction");
    fireEvent.click(within(ui.row).getByRole("button", { name: "Resend message" }));
    const confirm = await waitFor(() => body().getByRole("alertdialog", { name: "Confirm resend" }));
    expect(confirm.textContent).toContain("may already have been delivered");
    expect((await ui.client.turns.queue.list({ sessionId: ui.sessionId })).items).toHaveLength(1);

    fireEvent.click(within(confirm).getByRole("button", { name: "Cancel" }));
    await waitUntilGone(() => body().queryByRole("alertdialog", { name: "Confirm resend" }));
    expect((await ui.client.turns.queue.list({ sessionId: ui.sessionId })).items).toHaveLength(1);

    fireEvent.click(within(ui.row).getByRole("button", { name: "Resend message" }));
    const again = await waitFor(() => body().getByRole("alertdialog", { name: "Confirm resend" }));
    fireEvent.click(within(again).getByRole("button", { name: "Resend anyway" }));
    await waitFor(async () => {
      const items = (await ui.client.turns.queue.list({ sessionId: ui.sessionId })).items;
      expect(items).toHaveLength(1);
      expect(items[0]).toMatchObject({ kind: "message", state: "queued", delivery: null });
    });
    await waitFor(() => {
      const row = within(ui.menu).getByText("uncertain correction").closest("[data-slot=queue-item]") as HTMLElement;
      expect(within(row).getByRole("button", { name: "Delete message" })).toBeTruthy();
      expect(within(row).queryByRole("button", { name: "Dismiss uncertain message" })).toBeNull();
    });
  });
});
