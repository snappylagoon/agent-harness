import { cleanup, fireEvent, render, releaseDom, waitFor, within } from "./Dom";
import { afterEach, expect, test } from "bun:test";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { createQueryClient, QueryClientProvider, keys } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { AutomationDialog } from "@agent-harness/app/features/automation/AutomationDialog";
import { BrowserAccessProfileMode } from "../../packages/core/src/BrowserProfiles";
import { createLocalClient, type AgentClient } from "@agent-harness/client-sdk";
releaseDom();
const clients: AgentClient[] = [];
afterEach(async () => { cleanup(); await Promise.all(clients.splice(0).map(client => client.close())); });
const body = () => within(document.body);
async function setup(available = true, foreign = false) {
  const demo = createDemoBackend(), { session } = await demo.client.sessions.create({ title: "Consent fixture" });
  const writes: Record<string, unknown>[] = []; let rows: Record<string, unknown>[] = [], boundary = foreign;
  const client = createLocalClient(async request => {
    if (request.method === "browser.grants.list") return { available, items: boundary ? [{ id: "foreign", session_id: "different-session", revision: 1, origins: ["https://example.com"], screenshots: false, expires_at: Date.now() + 60000, state: "approved" }] : rows };
    if (request.method === "browser.grants.create") { writes.push(request.params); const row = { id: "grant", session_id: session.id, revision: 1, origins: request.params.origins, screenshots: request.params.screenshots, expires_at: request.params.expires_at, state: "approved" }; rows = [row]; return row; }
    if (request.method === "browser.grants.revoke") { writes.push(request.params); rows = rows.map(row => ({ ...row, revision: 2, state: "revoked" })); return rows[0]; }
    return demo.dispatch(request);
  }); clients.push(client, demo.client);
  const queries = createQueryClient();
  render(<ClientProvider value={{ client, mode: "demo", label: "Consent fixture" }}><QueryClientProvider client={queries}><AutomationDialog sessionId={session.id} onClose={() => {}} /></QueryClientProvider></ClientProvider>);
  return { demo, writes, session, queries, setForeign: () => { boundary = true; } };
}
test("person reviews exact origins with screenshot off, approves and revokes while dirty source survives tab changes", async () => {
  const f = await setup();
  fireEvent.click(body().getByRole("button", { name: "New script" }));
  fireEvent.change(body().getByLabelText("Script source"), { target: { value: "// retained draft\r\n" } });
  fireEvent.click(body().getByRole("tab", { name: "Browser consent" }));
  await waitFor(() => expect(body().getByLabelText("Approved origins")).toBeTruthy());
  expect((body().getByLabelText("Allow viewport screenshots") as HTMLInputElement).checked).toBe(false);
  fireEvent.change(body().getByLabelText("Approved origins"), { target: { value: "https://*.example.com" } });
  expect((body().getByRole("button", { name: "Review consent" }) as HTMLButtonElement).disabled).toBe(true);
  fireEvent.change(body().getByLabelText("Approved origins"), { target: { value: "https://example.com" } });
  await waitFor(() => expect((body().getByRole("button", { name: "Review consent" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.submit(body().getByRole("button", { name: "Review consent" }).closest("form")!);
  expect(f.writes).toHaveLength(0);
  fireEvent.click(body().getByRole("button", { name: "Approve browser access" }));
  await waitFor(() => expect(f.writes).toHaveLength(1));
  expect(f.writes[0]).toMatchObject({ session_id: f.session.id, origins: ["https://example.com"], screenshots: false });
  await waitFor(() => expect(body().getByRole("button", { name: "Revoke consent" })).toBeTruthy());
  fireEvent.click(body().getByRole("button", { name: "Revoke consent" }));
  await waitFor(() => expect(f.writes).toHaveLength(2)); expect(f.writes[1]).toEqual({ grant_id: "grant", expected_revision: 1 });
  fireEvent.click(body().getByRole("tab", { name: /Scripts/ }));
  expect((body().getByLabelText("Script source") as HTMLTextAreaElement).value).toContain("retained draft");
});
test.each(["unavailable", "foreign"] as const)("consent refuses to approve with %s availability/session response", async boundary => {
  const f = await setup(boundary !== "unavailable", boundary === "foreign");
  fireEvent.click(body().getByRole("tab", { name: "Browser consent" }));
  fireEvent.change(await body().findByLabelText("Approved origins"), { target: { value: "https://example.com" } });
  await waitFor(() => expect(body().getByText(/Native browser control is unavailable/)).toBeTruthy());
  expect((body().getByRole("button", { name: "Review consent" }) as HTMLButtonElement).disabled).toBe(true); expect(f.writes).toEqual([]);
});
test("foreign refetch cannot reuse cached available consent to approve", async () => {
  const f = await setup(); fireEvent.click(body().getByRole("tab", { name: "Browser consent" }));
  fireEvent.change(await body().findByLabelText("Approved origins"), { target: { value: "https://example.com" } });
  await waitFor(() => expect((body().getByRole("button", { name: "Review consent" }) as HTMLButtonElement).disabled).toBe(false));
  fireEvent.submit(body().getByRole("button", { name: "Review consent" }).closest("form")!);
  fireEvent.click(body().getByRole("button", { name: "Approve browser access" }));
  await body().findByRole("button", { name: "Revoke consent" });
  f.setForeign(); await f.queries.invalidateQueries({ queryKey: keys.browser.grants(f.session.id) });
  await body().findByText(/Native browser control is unavailable/);
  expect((body().getByRole("button", { name: "Review consent" }) as HTMLButtonElement).disabled).toBe(true); expect(f.writes).toHaveLength(1);
  expect(body().queryByRole("button", { name: "Revoke consent" })).toBeNull();
});
test("loading an allow list fills the origins, shows the skipped wildcards and grants nothing", async () => {
  const f = await setup(); await f.demo.client.browserProfiles.put({ name: "News", mode: BrowserAccessProfileMode.AllowList, patterns: ["news.example.com", "*.cdn.example.com"] });
  fireEvent.click(body().getByRole("tab", { name: "Browser consent" }));
  await body().findByRole("option", { name: "News" });
  fireEvent.change(body().getByLabelText("Access profile"), { target: { value: "news" } });
  fireEvent.click(body().getByRole("button", { name: "Load allow list into origins" }));
  expect((body().getByLabelText("Approved origins") as HTMLTextAreaElement).value).toBe("https://news.example.com");
  expect(body().getByText("1 wildcard pattern was skipped: consent needs exact origins")).toBeTruthy(); expect(f.writes).toEqual([]);
});
test("a deny list keeps the load action disabled with its reason", async () => {
  const f = await setup(); await f.demo.client.browserProfiles.put({ name: "Blocked", mode: BrowserAccessProfileMode.DenyList, patterns: ["bad.example.com"] });
  fireEvent.click(body().getByRole("tab", { name: "Browser consent" }));
  await body().findByRole("option", { name: "Blocked" });
  fireEvent.change(body().getByLabelText("Access profile"), { target: { value: "blocked" } });
  expect((body().getByRole("button", { name: "Load allow list into origins" }) as HTMLButtonElement).disabled).toBe(true);
  expect(body().getByText(/A deny list has no consent equivalent/)).toBeTruthy(); expect(f.writes).toEqual([]);
});
