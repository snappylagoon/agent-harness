import { cleanup, fireEvent, render, releaseDom, waitFor, within } from "./Dom";
import { afterEach, expect, test } from "bun:test";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { createQueryClient, QueryClientProvider } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { AutomationDialog } from "@agent-harness/app/features/automation/AutomationDialog";
import { createLocalClient, type AgentClient } from "@agent-harness/client-sdk";

releaseDom();
const clients: AgentClient[] = [];
afterEach(async () => { cleanup(); await Promise.all(clients.splice(0).map((client) => client.close())); });
const body = () => within(document.body);
const hash = "a".repeat(64);
const runRow = (id: string, state: object, report: object | null) => ({ id, session_id: "s", request_id: id, script_id: `script_${id}`, source_revision: 3, source_sha256: hash, grant_id: "g", target: "windows_local", runtime_bundle_sha256: null, deadline_at: 1_700_000_000_000, state, retry_of: null, report, revision: 4, created_at: 1, updated_at: 2 });
const rejected = runRow("rej", { phase: "terminal", outcome: "rejected", reason: "runtime_unavailable", finished_at: 2 }, { assertions: [{ title: "page <b>loads</b>", outcome: "failed", duration_ms: 12 }] });
const queued = runRow("que", { phase: "queued" }, null);

async function open(items: object[]) {
  const demo = createDemoBackend({ validate: true });
  const { session } = await demo.client.sessions.create({ title: "Runs" });
  const client = createLocalClient(async (request) => {
    if (request.method === "automation.runs.list") return { items, next_cursor: null };
    if (request.method === "automation.runs.get") return items.find((row) => (row as { id: string }).id === (request.params as { run_id: string }).run_id);
    if (request.method === "automation.artifacts.list") return { items: [] };
    return demo.dispatch(request);
  });
  clients.push(demo.client, client);
  render(<ClientProvider value={{ client, mode: "demo", label: "Fixture" }}><QueryClientProvider client={createQueryClient()}><AutomationDialog sessionId={session.id} onClose={() => {}} /></QueryClientProvider></ClientProvider>);
  fireEvent.click(body().getByRole("tab", { name: "Runs" }));
}

test("empty Runs tab shows an empty state", async () => {
  await open([]);
  await body().findByText("No runs yet.");
});

test("a rejected run shows the unavailable message and its assertions, without Cancel", async () => {
  await open([rejected]);
  fireEvent.click(await body().findByRole("button", { name: /script_rej/ }));
  await body().findByText("Managed execution is unavailable on this host.");
  expect(body().getByText(/page <b>loads<\/b> · Failed · 12 ms/)).toBeTruthy();
  expect(body().queryByRole("button", { name: "Cancel run" })).toBeNull();
});

test("a queued run can be cancelled", async () => {
  await open([queued]);
  fireEvent.click(await body().findByRole("button", { name: /script_que/ }));
  await waitFor(() => body().getByRole("button", { name: "Cancel run" }));
});
