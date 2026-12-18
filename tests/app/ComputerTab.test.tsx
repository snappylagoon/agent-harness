import { afterEach, beforeEach, describe, expect, test } from "bun:test";

import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { createQueryClient, QueryClientProvider } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { currentComputerPrefs, resetComputerPrefs, setComputerPrefs } from "@agent-harness/app/features/computer/ComputerPrefs";
import { ComputerAvailabilityKind, computerPageView } from "@agent-harness/app/features/settings/ComputerModel";
import { ComputerTab } from "@agent-harness/app/features/settings/ComputerTab";

import { cleanup, fireEvent, render, waitFor } from "./Dom";

beforeEach(() => { resetComputerPrefs(); setComputerPrefs({ screenshotsToModel: false }, null); });
afterEach(cleanup);

describe("computerPageView", () => {
  const grant = { mode: "drive", state: "approved", screenshots: false };
  test.each([
    ["no session", [], ComputerAvailabilityKind.NoSession],
    ["not answered yet", [{ isError: false }], ComputerAvailabilityKind.Checking],
    ["every read failed", [{ isError: true }], ComputerAvailabilityKind.Failed],
    ["unavailable", [{ isError: false, data: { available: false, reason: "os", grant: null } }], ComputerAvailabilityKind.Unavailable],
    ["available", [{ isError: false, data: { available: true, grant: null } }], ComputerAvailabilityKind.Available],
    ["available with a grant", [{ isError: false, data: { available: true, grant } }], ComputerAvailabilityKind.Available],
  ])("%s", (_name, readings, kind) => expect(computerPageView(readings).kind).toBe(kind));
  test("the mode is the active grant's", () => expect(computerPageView([{ isError: false, data: { available: true, grant } }])).toEqual({ kind: ComputerAvailabilityKind.Available, mode: "drive" }));
});

function open() {
  const demo = createDemoBackend({ validate: true });
  return render(
    <ClientProvider value={{ client: demo.client, ai: {} as never, mode: "demo", label: "Fixture" }}>
      <QueryClientProvider client={createQueryClient()}>
        <ComputerTab sessionIds={[]} />
      </QueryClientProvider>
    </ClientProvider>,
  );
}

describe("Settings > Computer on the demo backend", () => {
  test("without a session the page reads the host-wide status and changes nothing", async () => {
    const view = open();
    await waitFor(() => expect(view.getByRole("status").textContent).not.toMatch(/Checking|Open a chat/));
    expect(currentComputerPrefs().screenshotsToModel).toBe(false);
  });
  test("the screenshots consent is off and a toggle sets the preference", async () => {
    const view = open();
    const toggle = view.getByRole("switch", { name: "Send screenshots to the model" });
    expect(toggle.getAttribute("aria-checked")).toBe("false");
    fireEvent.click(toggle);
    await waitFor(() => expect(currentComputerPrefs().screenshotsToModel).toBe(true));
  });
  test("the consent text says the app tells the host while it is open", () => {
    const text = open().container.textContent ?? "";
    expect(text).toContain("This app tells the host your choice while it is open");
    expect(text).not.toContain("Kept in this app only");
  });
  test("the allowed applications section is the profile list, not a placeholder", async () => {
    const view = open();
    await waitFor(() => expect(view.getByText("No computer profile yet. Without one an agent may use any window you grant.")).toBeTruthy());
    expect(view.container.querySelector("[aria-disabled=true]")).toBeNull();
  });
});
