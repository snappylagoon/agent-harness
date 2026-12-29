import { afterEach, expect, spyOn, test } from "bun:test";
import { cleanup, fireEvent, releaseDom, render, waitFor, waitUntilGone, within } from "./Dom";
import { clearPluginState, writePluginState } from "@agent-harness/app/lib/PluginState";
import { AccountUsageKind, UsageAccountId } from "@agent-harness/protocol";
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
test.each([
  [UsageAccountId.Codex, "7d · 3% used"],
  [UsageAccountId.DeepSeek, "$76.44"],
  [UsageAccountId.OpenRouter, "Key spend: $5.50"],
])("hover previews only %s and click opens all accounts", async (id, detail) => {
  const { view } = setup();
  const item = await waitFor(() => {
    const element = view.container.querySelector<HTMLElement>(`[data-provider="${id}"]`);
    expect(element).toBeTruthy();
    return element!;
  });
  fireEvent.mouseEnter(item);
  fireEvent.mouseMove(item);
  const card = await waitFor(() => {
    const element = document.querySelector('[data-slot="hover-card-content"]');
    expect(element?.textContent).toContain(detail);
    return element!;
  });
  expect(card.textContent?.match(/Checked /g)).toHaveLength(1);
  fireEvent.click(item);
  await waitFor(() => view.getByRole("list", { name: "Account usage" }));
  await waitFor(() => expect(card.isConnected).toBe(false));
});

test("the account footer opens separate Codex windows and provider balances", async () => {
  const { view } = setup();
  const trigger = await waitFor(() => view.getByRole("button", { name: "Account usage and balances" }));
  await waitFor(() => expect(trigger.textContent).toContain("$76.44"));
  expect(trigger.textContent).toContain("7d · 3%");
  fireEvent.click(trigger);
  const list = await waitFor(() => view.getByRole("list", { name: "Account usage" }));
  expect(within(list).getByRole("progressbar", { name: "Codex 7d usage" }).getAttribute("aria-valuenow")).toBe("3");
  expect(list.textContent).toContain("Key spend: $5.50");
});

test("the open Codex countdown ticks and refreshes a due reset once across reopening", async () => {
  const { demo, view } = setup();
  const trigger = view.getByRole("button", { name: "Account usage and balances" });
  await waitFor(() => expect(trigger.textContent).toContain("7d · 3%"));
  const snapshot = await demo.client.usage.accounts({});
  const initialTime = Date.now();
  const reset = new Date(initialTime + 120).toISOString();
  const usage = { accounts: snapshot.accounts.map(row => row.id === UsageAccountId.Codex && row.state === AccountUsageKind.Limits ? { ...row, windows: [{ label: "7d", usedPercent: 3, resetsAt: reset }] } : row) };
  const time = spyOn(Date, "now").mockReturnValue(initialTime);
  const read = spyOn(demo.client.usage, "accounts").mockResolvedValue(usage);
  try {
    fireEvent.click(trigger);
    const refresh = await waitFor(() => view.getByRole("button", { name: "Refresh account usage" }));
    fireEvent.click(refresh);
    await waitFor(() => view.getByText("Resets in 1m"));
    read.mockClear();
    time.mockReturnValue(initialTime + 120);
    await waitFor(() => view.getByText("Reset due"));
    await waitFor(() => expect(read.mock.calls).toEqual([[{ refresh: true }]]));
    await waitFor(() => expect(refresh.hasAttribute("disabled")).toBe(false));
    fireEvent.click(trigger);
    await waitUntilGone(() => view.queryByRole("list", { name: "Account usage" }));
    fireEvent.click(trigger);
    await waitFor(() => view.getByText("Reset due"));
    expect(read).toHaveBeenCalledTimes(1);
  } finally {
    time.mockRestore();
    read.mockRestore();
  }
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


test.each([
  { left: 0, dy: 40, dx: 0, ctrl: false, next: 40, prevented: true },
  { left: 50, dy: -30, dx: 0, ctrl: false, next: 20, prevented: true },
  { left: 200, dy: 40, dx: 0, ctrl: false, next: 200, prevented: false },
  { left: 0, dy: -40, dx: 0, ctrl: false, next: 0, prevented: false },
  { left: 0, dy: 0, dx: 40, ctrl: false, next: 0, prevented: false },
  { left: 0, dy: 40, dx: 0, ctrl: true, next: 0, prevented: false },
])("usage wheel scrolls sideways only when appropriate: %j", ({ left, dy, dx, ctrl, next, prevented }) => {
  const { view } = setup();
  const trigger = view.getByRole("button", { name: "Account usage and balances" });
  const strip = trigger.querySelector<HTMLElement>('[data-slot="account-usage-strip"]')!;
  Object.defineProperties(strip, { clientWidth: { value: 100 }, scrollWidth: { value: 300 } });
  strip.scrollLeft = left;
  const event = new window.WheelEvent("wheel", { deltaY: dy, deltaX: dx, ctrlKey: ctrl, bubbles: true, cancelable: true });
  Object.defineProperty(event, "ctrlKey", { value: ctrl });
  fireEvent(strip, event);
  expect(strip.scrollLeft).toBe(next);
  expect(event.defaultPrevented).toBe(prevented);
  expect(view.queryByRole("list", { name: "Account usage" })).toBeNull();
});


test.each([
  { labels: ["Gemini 7d", "Gemini 5h", "Claude/GPT 7d", "Claude/GPT 5h"], expected: "29%" },
  { labels: ["Gemini 7d", "Claude/GPT 5h"], expected: "41%" },
  { labels: ["Other 5h"], expected: "41%" },
])("Antigravity indicator prefers Gemini 5h with reported-window fallbacks: %j", async ({ labels, expected }) => {
  const { demo, view } = setup(true);
  const trigger = view.getByRole("button", { name: "Account usage and balances" });
  await waitFor(() => expect(trigger.textContent).toContain("$76.44"));
  spyOn(demo.client.usage, "accounts").mockResolvedValue({ accounts: [{
    id: UsageAccountId.Antigravity, name: "Antigravity", checkedAt: new Date().toISOString(),
    state: AccountUsageKind.Limits, plan: null,
    windows: labels.map((label, index) => ({ label, usedPercent: index === 0 ? 41 : index === 1 && label === "Gemini 5h" ? 29 : 0, resetsAt: null })),
  }] });
  fireEvent.click(view.getByRole("button", { name: "Refresh account usage" }));
  await waitFor(() => expect(trigger.textContent).toBe(expected));
  const item = trigger.querySelector(`[data-provider="${UsageAccountId.Antigravity}"]`)!;
  fireEvent.mouseEnter(item);
  fireEvent.mouseMove(item);
  await waitFor(() => expect(document.querySelector('[data-slot="hover-card-content"]')?.textContent).toContain(labels[0]!));
});

test.each(["drop", "escape", "pointercancel", "lostcapture", "blur", "outside"] as const)("pointer reorder settles on %s without moving rows during hover", async finish => {
  const { view } = setup(true);
  const list = await waitFor(() => view.getByRole("list", { name: "Account usage" }));
  const rows = Array.from(list.children) as HTMLElement[];
  const original = rows.map(row => row.dataset.account);
  const viewport = list.parentElement!;
  const rectangle = (top: number, bottom: number) => ({ left: 0, right: 400, top, bottom, width: 400, height: bottom - top, x: 0, y: top, toJSON: () => ({}) });
  const bounds = spyOn(viewport, "getBoundingClientRect").mockReturnValue(rectangle(0, 800));
  const measurements = rows.map((row, index) => spyOn(row, "getBoundingClientRect").mockReturnValue(rectangle(index === 0 ? 100 : 300 + (index - 1) * 70, 300 + index * 70)));
  try {
    const handle = within(rows[0]!).getByRole("button");
    fireEvent.pointerDown(handle, { button: 0, pointerId: 7, clientX: 50, clientY: 130 });
    await waitFor(() => expect(rows[0]!.hasAttribute("data-dragging")).toBe(true), { timeout: 1000 });
    const end = 300 + (rows.length - 1) * 70 - 5;
    fireEvent.pointerMove(list, { pointerId: 7, clientX: 50, clientY: end });
    await waitFor(() => expect(list.querySelector('[data-slot="account-usage-drop-marker"]')).toBeTruthy());
    fireEvent.pointerMove(list, { pointerId: 7, clientX: 51, clientY: end });
    expect(Array.from(list.children).map(row => (row as HTMLElement).dataset.account)).toEqual(original);
    expect(document.querySelector('[data-slot="account-usage-drag-ghost"]')?.getAttribute("aria-hidden")).toBe("true");
    if (finish === "escape") fireEvent.keyDown(handle, { key: "Escape" });
    else if (finish === "pointercancel") fireEvent.pointerCancel(list, { pointerId: 7 });
    else if (finish === "lostcapture") fireEvent.lostPointerCapture(list, { pointerId: 7 });
    else if (finish === "blur") fireEvent(window, new Event("blur"));
    fireEvent.pointerUp(list, { pointerId: 7, clientX: finish === "outside" ? 500 : 50, clientY: end });
    const expected = finish === "drop" ? [...original.slice(1), original[0]] : original;
    await waitFor(() => expect(Array.from(list.children).map(row => (row as HTMLElement).dataset.account)).toEqual(expected));
    await waitFor(() => expect(document.querySelector('[data-slot="account-usage-drag-ghost"]')).toBeNull());
  } finally {
    bounds.mockRestore();
    measurements.forEach(measure => measure.mockRestore());
  }
});
