import { afterEach, expect, test } from "bun:test";
import { cleanup, fireEvent, render, waitFor, within } from "./Dom";
import axe from "axe-core";
import type { AgentClient, CallOptions, StorageInventorySummary } from "@agent-harness/client-sdk";
import { createLocalization } from "@agent-harness/i18n";
import { useLocalization } from "@agent-harness/i18n/react";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { createQueryClient, keys, QueryClientProvider } from "@agent-harness/app/client/Query";
import { AppLocalization } from "@agent-harness/app/features/localization/AppLocalization";
import { StorageInventoryTab } from "@agent-harness/app/features/settings/StorageInventoryTab";
import { offered, selectedOption } from "@agent-harness/app/features/settings/SettingsNav";
import { storageSnapshot, storageOwnerSnapshot } from "./StorageInventoryFixture";

afterEach(() => { fireEvent(window, new Event("online")); cleanup(); });

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason: unknown) => void;
  const promise = new Promise<T>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}

function LocaleSwitch() {
  const { activate } = useLocalization();
  return <button onClick={() => void activate("en-XA")}>Test locale switch</button>;
}

function mount(read: (options?: CallOptions) => Promise<StorageInventorySummary>, engine?: ReturnType<typeof createLocalization>) {
  const client = { getStorageInventory: read } as unknown as AgentClient;
  const queries = createQueryClient();
  const page = <ClientProvider value={{ client, mode: "demo", label: "Test" }}>
    <QueryClientProvider client={queries}><StorageInventoryTab /></QueryClientProvider>
  </ClientProvider>;
  const view = render(engine ? <AppLocalization engine={engine} development><LocaleSwitch />{page}</AppLocalization> : page);
  return { ...view, queries };
}

const refresh = (view: ReturnType<typeof mount>) => fireEvent.click(view.getByRole("button", { name: "Refresh inventory" }));

test("storage preview is a Data tab offered only to operators", () => {
  expect(offered(true).find(group => group.title === "Data")?.options.some(option => option.id === "storage")).toBe(true);
  expect(selectedOption("storage", false, [])).toBe("host");
});

test("scanning requires an explicit refresh and forwards cancellation only", async () => {
  const pending = deferred<StorageInventorySummary>();
  const inputs: Array<CallOptions | undefined> = [];
  const view = mount(options => { inputs.push(options); return pending.promise; });
  expect(inputs).toEqual([]);
  refresh(view);
  await waitFor(() => expect(inputs).toHaveLength(1));
  expect(Object.keys(inputs[0]!)).toEqual(["signal"]);
  expect(inputs[0]!.signal).toBeInstanceOf(AbortSignal);
  expect((view.getByRole("button", { name: "Refresh inventory" }) as HTMLButtonElement).disabled).toBe(true);
  expect(view.getByRole("status").textContent).toContain("Scanning approved host areas");
  expect(view.container.querySelector('[aria-busy="true"]')).not.toBeNull();
  pending.resolve(storageSnapshot());
  await waitFor(() => view.getByRole("table"));
  fireEvent.focus(window);
  fireEvent(window, new Event("online"));
  expect(inputs).toHaveLength(1);
});

test("a partial snapshot renders category bytes, retention, protected reasons and scope", async () => {
  const view = mount(async () => storageSnapshot({ status: "partial", stopReason: "time_limit", issues: [{ reason: "unreadable", count: 2 }] }));
  refresh(view);
  const table = await waitFor(() => view.getByRole("table"));
  const row = within(table).getByRole("rowheader", { name: "Persistent" }).closest("tr")!;
  expect(row.textContent).toContain("4.0 KB");
  expect(row.textContent).toContain("Keep: 1. Age-based: 0. Expired: 0.");
  expect(row.textContent).toContain("Protected storage category: 1");
  expect(within(table).getAllByRole("rowheader")).toHaveLength(6);
  expect(view.getByText("Incomplete scan")).toBeTruthy();
  expect(view.getByText("Scan time limit reached")).toBeTruthy();
  expect(view.getByRole("region", { name: "Scan issues" }).textContent).toContain("Metadata could not be read: 2");
  expect(view.getByRole("region", { name: "Excluded from this inventory" }).textContent).toContain("Tenant data");
  expect(view.queryByRole("button", { name: /delete|clean|apply/i })).toBeNull();
});

test("a failed initial scan hides private error details and retries on request", async () => {
  let calls = 0;
  const view = mount(async () => { if (++calls === 1) throw Error("C:/private/secret-file"); return storageSnapshot(); });
  refresh(view);
  await waitFor(() => view.getByRole("alert"));
  expect(view.container.textContent).not.toContain("secret-file");
  expect(view.queryByRole("table")).toBeNull();
  fireEvent.click(view.getByRole("button", { name: "Retry inventory" }));
  await waitFor(() => view.getByRole("table"));
  expect(calls).toBe(2);
});

test("refresh keeps a prior snapshot through failure and replaces it on retry", async () => {
  const pending = deferred<StorageInventorySummary>();
  let calls = 0;
  const view = mount(() => {
    calls++;
    if (calls === 1) return Promise.resolve(storageSnapshot());
    if (calls === 2) return pending.promise;
    return Promise.resolve(storageSnapshot({ generatedAtMs: 1_800_000_001_000, totals: { observedBytes: null, candidateBytes: 0, candidateFiles: 0, protectedFiles: 1 } }));
  });
  refresh(view);
  await waitFor(() => view.getByRole("table"));
  refresh(view);
  expect(view.getByRole("table")).toBeTruthy();
  await waitFor(() => expect(view.getByRole("status").textContent).toContain("previous snapshot remains visible"));
  pending.reject(Error("offline"));
  await waitFor(() => expect(view.getByRole("alert").textContent).toContain("outdated"));
  expect(view.getByRole("table")).toBeTruthy();
  fireEvent.click(view.getByRole("button", { name: "Retry inventory" }));
  await waitFor(() => expect(view.queryByRole("alert")).toBeNull());
  await waitFor(() => view.getByText("Unavailable"));
  expect(view.queries.getQueryData<StorageInventorySummary>(keys.storage.inventory)?.generatedAtMs).toBe(1_800_000_001_000);
});

test("leaving cancels the scan and ignores a late completion", async () => {
  const pending = deferred<StorageInventorySummary>();
  let signal: AbortSignal | undefined;
  const view = mount(options => { signal = options?.signal; return pending.promise; });
  refresh(view);
  await waitFor(() => expect(signal).toBeDefined());
  view.unmount();
  expect(signal!.aborted).toBe(true);
  pending.resolve(storageSnapshot());
  await pending.promise;
  expect(view.queries.getQueryData(keys.storage.inventory)).toBeUndefined();
});

test("a not-configured response shows unknown observed bytes and never claims the device is empty", async () => {
  const empty = storageSnapshot();
  const view = mount(async () => storageSnapshot({
    categories: empty.categories.map(category => ({ ...category, files: 0, observedBytes: null, protectedFiles: 0, oldestAgeMs: null, newestAgeMs: null, retention: { keepFiles: 0, ageBasedFiles: 0, expiredFiles: 0 }, protectionReasons: [] })),
    status: "partial", issues: [{ reason: "not_configured", count: 1 }],
    totals: { observedBytes: null, candidateBytes: 0, candidateFiles: 0, protectedFiles: 0 },
  }));
  refresh(view);
  await waitFor(() => view.getByText("No approved storage root configured: 1"));
  expect(view.getByText(/No files were observed in the approved areas/)).toBeTruthy();
  expect(view.getAllByText("Unavailable").length).toBeGreaterThan(0);
});

test("the populated preview has no axe accessibility violations", async () => {
  const view = mount(async () => storageOwnerSnapshot());
  refresh(view);
  await waitFor(() => view.getByRole("table", { name: "Source coverage" }));
  const result = await axe.run(view.container, { runOnly: ["wcag2a", "wcag2aa", "wcag21a", "wcag21aa"], rules: { "color-contrast": { enabled: false } } });
  expect(result.violations.map(item => item.id)).toEqual([]);
});

test("changing locale preserves the snapshot and translates its controls", async () => {
  const engine = createLocalization({ development: true });
  let calls = 0;
  const view = mount(async () => { calls++; return storageSnapshot(); }, engine);
  refresh(view);
  await waitFor(() => view.getByRole("table"));
  fireEvent.click(view.getByRole("button", { name: "Test locale switch" }));
  await waitFor(() => expect(view.queryByRole("button", { name: "Refresh inventory" })).toBeNull());
  expect(view.getByRole("table")).toBeTruthy();
  expect(calls).toBe(1);
});

test("eligible bytes and age-based policy counts come from the host observation", async () => {
  const snapshot = storageSnapshot();
  snapshot.categories[0] = {
    ...snapshot.categories[0]!, files: 2, observedBytes: 512, candidateBytes: 256,
    candidateFiles: 1, protectedFiles: 1,
    retention: { keepFiles: 0, ageBasedFiles: 2, expiredFiles: 1 },
    protectionReasons: [{ reason: "within_retention", files: 1 }],
  };
  snapshot.totals = { observedBytes: 4608, candidateBytes: 256, candidateFiles: 1, protectedFiles: 2 };
  const view = mount(async () => snapshot);
  refresh(view);
  const table = await waitFor(() => view.getByRole("table"));
  const row = within(table).getByRole("rowheader", { name: "Transient" }).closest("tr")!;
  const cells = within(row).getAllByRole("cell");
  expect(cells[1]!.textContent).toBe("1 file · 256 B");
  expect(cells[2]!.textContent).toContain("Within retention period: 1");
  expect(cells[3]!.textContent).toContain("Keep: 0. Age-based: 2. Expired: 1.");
});

test("an offline refresh fails visibly instead of queuing a scan for reconnect", async () => {
  let calls = 0;
  const view = mount(async () => { calls++; throw Error("offline"); });
  fireEvent(window, new Event("offline"));
  refresh(view);
  await waitFor(() => view.getByRole("alert"));
  expect(calls).toBe(1);
  fireEvent(window, new Event("online"));
  await Promise.resolve();
  expect(calls).toBe(1);
});

test("legacy hosts show category observations without inventing source coverage or durations", async () => {
  const view = mount(async () => storageSnapshot());
  refresh(view);
  await waitFor(() => view.getByRole("table"));
  expect(view.getByText(/This host did not report source coverage/)).toBeTruthy();
  expect(view.queryByRole("table", { name: "Source coverage" })).toBeNull();
  expect(view.getAllByText("Retention duration unavailable")).toHaveLength(6);
});

test.each([
  [undefined, "Retention duration unavailable"],
  [[], "No automatic age policy reported; keep and protection rules still apply."],
  [[0, 0.5, 7], "Configured retention: 0.5 days"],
] as const)("configured retention metadata %p keeps unknown, manual and actual durations distinct", async (retentionDays, expected) => {
  const snapshot = storageSnapshot();
  snapshot.categories[0] = { ...snapshot.categories[0]!, retentionDays: retentionDays === undefined ? undefined : [...retentionDays] };
  const view = mount(async () => snapshot);
  refresh(view);
  const table = await waitFor(() => view.getByRole("table"));
  const row = within(table).getByRole("rowheader", { name: "Transient" }).closest("tr")!;
  expect(within(row).getByText(expected)).toBeTruthy();
  if (retentionDays?.length) {
    expect(within(row).getByText("Configured retention: 0 days")).toBeTruthy();
    expect(within(row).getByText("Configured retention: 7 days")).toBeTruthy();
  } else {
    expect(within(row).queryByText(/Configured retention:/)).toBeNull();
  }
});

test.each([
  ["Speech models", "Protected", "1 file", "4.0 KB"],
  ["Host diagnostics", "Unavailable", "Unavailable", "Unavailable"],
  ["Tool output", "Unavailable", "Unavailable", "Unavailable"],
  ["Session JSONL", "Unavailable", "Unavailable", "Unavailable"],
  ["Provenance", "Unavailable", "Unavailable", "Unavailable"],
  ["Checkpoint cache", "Unavailable", "Unavailable", "Unavailable"],
])("source %s preserves coverage status, observed counts and byte availability", async (name, status, count, bytes) => {
  const view = mount(async () => storageOwnerSnapshot());
  refresh(view);
  const table = await waitFor(() => view.getByRole("table", { name: "Source coverage" }));
  const row = within(table).getByRole("rowheader", { name }).closest("tr")!;
  const cells = within(row).getAllByRole("cell");
  expect(within(cells[0]!).getByText(status)).toBeTruthy();
  expect(cells[1]!.textContent).toBe(count);
  expect(cells[2]!.textContent).toBe(bytes);
});

test("current host reports tenant isolation and protection without claiming owner data was measured", async () => {
  const view = mount(async () => storageOwnerSnapshot());
  refresh(view);
  const table = await waitFor(() => view.getByRole("table", { name: "Source coverage" }));
  expect(within(table).getAllByText(/tenant isolation is not established/)).toHaveLength(5);
  expect(within(table).getAllByText(/Protected data, managed through its owning feature/)).toHaveLength(3);
  expect(within(table).queryByText(/Partial provenance coverage: other timelines/)).toBeNull();
  const speech = within(table).getByRole("rowheader", { name: "Speech models" }).closest("tr")!;
  expect(within(speech).getByText("Keep policy")).toBeTruthy();
  expect(view.getByRole("region", { name: "Scan issues" }).textContent).toContain("Host exclusion: 5");
});

test("a supplied sub-millisecond policy is not rounded into zero days", async () => {
  const snapshot = storageSnapshot();
  snapshot.categories[0] = { ...snapshot.categories[0]!, retentionDays: [0.00000001] };
  const view = mount(async () => snapshot);
  refresh(view);
  const table = await waitFor(() => view.getByRole("table"));
  const row = within(table).getByRole("rowheader", { name: "Transient" }).closest("tr")!;
  expect(within(row).getByText("Configured retention: 0.00000001 days")).toBeTruthy();
  expect(within(row).queryByText("Configured retention: 0 days")).toBeNull();
});

test.each([
  ["protected", "keep_policy", 0, 0, "Protected", "0 files", "0 B"],
  ["partial", "unattributed_excluded", 2, null, "Incomplete coverage", "2 files", "Unavailable"],
] as const)("compatible hosts can still report %s owner observations", async (status, reason, files, observedBytes, label, count, bytes) => {
  const view = mount(async () => storageSnapshot({ status: "partial", sources: [{ id: "provenance", classification: "sensitive", status, reason, files, observedBytes }] }));
  refresh(view);
  const table = await waitFor(() => view.getByRole("table", { name: "Source coverage" }));
  const row = within(table).getByRole("rowheader", { name: "Provenance" }).closest("tr")!;
  const cells = within(row).getAllByRole("cell");
  expect(within(cells[0]!).getByText(label)).toBeTruthy();
  expect(cells[1]!.textContent).toBe(count);
  expect(cells[2]!.textContent).toBe(bytes);
});

test("current unavailable owner storage has unknown bytes and no configured automatic expiry", async () => {
  const view = mount(async () => storageOwnerSnapshot());
  refresh(view);
  const table = await waitFor(() => view.getByRole("table", { name: /Storage categories/ }));
  const row = within(table).getByRole("rowheader", { name: "Sensitive" }).closest("tr")!;
  const cells = within(row).getAllByRole("cell");
  expect(cells[0]!.textContent).toBe("0 files · Unavailable");
  expect(within(row).queryByText(/Configured retention:/)).toBeNull();
  expect(within(row).getByText("No automatic age policy reported; keep and protection rules still apply.")).toBeTruthy();
});

test("partial eligibility totals and columns are explicitly limited to observed files", async () => {
  const view = mount(async () => storageOwnerSnapshot());
  refresh(view);
  const table = await waitFor(() => view.getByRole("table", { name: /Storage categories/ }));
  const label = "Eligible among observed files only";
  expect(within(table).getByRole("columnheader", { name: label })).toBeTruthy();
  const row = view.getByText(label, { selector: "span" }).closest('[data-slot="settings-row"]');
  if (!(row instanceof HTMLElement)) throw new Error("Eligibility settings row missing");
  expect(within(row).getByText("0 files · 0 B")).toBeTruthy();
  expect(within(row).getByText(/zero eligible observations do not rule out eligible files elsewhere/)).toBeTruthy();
  expect(view.getByText("Incomplete scan")).toBeTruthy();
});
