import { afterEach, expect, spyOn, test } from "bun:test";
import { cleanup, fireEvent, releaseDom, render, waitFor, waitUntilGone, within } from "./Dom";
import { clearPluginState, writePluginState } from "@agent-harness/app/lib/PluginState";
import { ACCOUNT_ORDER_KEY } from "@agent-harness/app/features/cost/AccountOrder";
import { AccountUsageButton, AccountUsagePanel } from "@agent-harness/app/features/cost/AccountUsage";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { QueryClientProvider, createQueryClient } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";

releaseDom();
afterEach(() => { cleanup(); clearPluginState("app", ACCOUNT_ORDER_KEY); });
function setup(standalone = false) {
  const demo = createDemoBackend({ validate: true });
  const view = render(<QueryClientProvider client={createQueryClient()}><ClientProvider value={{ client: demo.client, mode: "demo", label: "Demo" }}><AccountUsageButton />{standalone ? <AccountUsagePanel /> : null}</ClientProvider></QueryClientProvider>);
  return { demo, view };
}
test("the account footer opens separate Codex windows and provider balances", async () => {
  const { view } = setup();
  const trigger = await waitFor(() => view.getByRole("button", { name: "Account usage and balances" }));
  await waitFor(() => expect(trigger.textContent).toContain("$76.44"));
  expect(trigger.textContent).not.toContain("Used");
  fireEvent.click(trigger);
  const list = await waitFor(() => view.getByRole("list", { name: "Account usage" }));
  expect(within(list).getByRole("progressbar", { name: "Codex 7d usage" }).getAttribute("aria-valuenow")).toBe("3");
  expect(list.textContent).toContain("Key spend: $5.50");
});

test("keyboard reordering survives closing and reopening the popup", async () => {
  const { view } = setup();
  const trigger = view.getByRole("button", { name: "Account usage and balances" });
  fireEvent.click(trigger);
  const list = await waitFor(() => view.getByRole("list", { name: "Account usage" }));
  fireEvent.keyDown(within(list).getByRole("button", { name: "Reorder Codex" }), { key: "End" });
  await waitFor(() => expect(list.lastElementChild?.getAttribute("data-account")).toBe("codex"));
  expect(trigger.textContent!.indexOf("$24.50")).toBeLessThan(trigger.textContent!.indexOf("3%"));
  fireEvent.click(trigger);
  await waitUntilGone(() => view.queryByRole("list", { name: "Account usage" }));
  fireEvent.click(trigger);
  const reopened = await waitFor(() => view.getByRole("list", { name: "Account usage" }));
  expect(reopened.lastElementChild?.getAttribute("data-account")).toBe("codex");
});

test("the trigger loads the saved account order before the popup opens", async () => {
  writePluginState("app", ACCOUNT_ORDER_KEY, ["openrouter", "deepseek", "codex"]);
  const { view } = setup();
  const trigger = view.getByRole("button", { name: "Account usage and balances" });
  await waitFor(() => expect(trigger.textContent).toContain("$76.44"));
  expect(trigger.textContent!.indexOf("$24.50")).toBeLessThan(trigger.textContent!.indexOf("$76.44"));
});

test("reordering the standalone panel updates the closed trigger", async () => {
  const { view } = setup(true);
  const trigger = view.getByRole("button", { name: "Account usage and balances" });
  const list = await waitFor(() => view.getByRole("list", { name: "Account usage" }));
  fireEvent.keyDown(within(list).getByRole("button", { name: "Reorder OpenRouter" }), { key: "Home" });
  await waitFor(() => expect(trigger.textContent!.indexOf("$24.50")).toBeLessThan(trigger.textContent!.indexOf("3%")));
});
test.each([true, false])("refresh updates the shared footer or retains the previous snapshot: succeeds=%s", async succeeds => {
  const { demo, view } = setup();
  const trigger = await waitFor(() => view.getByRole("button", { name: "Account usage and balances" }));
  await waitFor(() => expect(trigger.textContent).toContain("$76.44"));
  const snapshot = await demo.client.usage.accounts({});
  const read = spyOn(demo.client.usage, "accounts");
  if (succeeds) read.mockResolvedValue({ accounts: snapshot.accounts.map(row => row.state === "balance" && row.id === "deepseek" ? { ...row, balances: [{ currency: "USD", remaining: "75.00", label: "Balance" }] } : row) });
  else read.mockRejectedValue(new Error("Offline"));
  fireEvent.click(trigger);
  fireEvent.click(await waitFor(() => view.getByRole("button", { name: "Refresh account usage" })));
  if (succeeds) await waitFor(() => expect(trigger.textContent).toContain("$75.00"));
  else {
    await waitFor(() => view.getByRole("alert"));
    expect(trigger.textContent).toContain("$76.44");
  }
});
