import { cleanup, fireEvent, render, releaseDom, waitFor, within } from "./Dom";
import { afterEach, expect, test } from "bun:test";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { createQueryClient, QueryClientProvider } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { AutomationDialog } from "@agent-harness/app/features/automation/AutomationDialog";
import { AutomationProvider, useOpenAutomation } from "@agent-harness/app/features/automation/AutomationProvider";
import { useBusInvalidation } from "@agent-harness/app/features/events/useBusInvalidation";
import { createLocalClient, type AgentClient } from "@agent-harness/client-sdk";

releaseDom();
const clients: AgentClient[] = [];
afterEach(async () => { cleanup(); await Promise.all(clients.splice(0).map((client) => client.close())); });
function Refresh() { useBusInvalidation(); return null; }
function mount(client: AgentClient, sessionId: string) {
  clients.push(client);
  return render(<ClientProvider value={{ client, mode: "demo", label: "Fixture" }}><QueryClientProvider client={createQueryClient()}><Refresh /><AutomationDialog sessionId={sessionId} onClose={() => {}} /></QueryClientProvider></ClientProvider>);
}
const body = () => within(document.body);
const editor = () => within(body().getByRole("region", { name: "Script editor" }));
const source = (): HTMLTextAreaElement => body().getByLabelText("Script source");
const manifest = { apiVersion: 1, language: "typescript" } as const;

test("responsive menu unmount keeps the open editor and its dirty draft", async () => {
  const demo = createDemoBackend({ validate: true });
  clients.push(demo.client);
  const { session } = await demo.client.sessions.create({ title: "Resize" });
  await demo.client.automation.scripts.create({ sessionId: session.id, name: "Resize source", source: "// base\r\n", manifest });
  const queries = createQueryClient();
  function Opener() { const open = useOpenAutomation(); return <button onClick={() => open(session.id)}>Open scripts</button>; }
  const tree = (showMenu: boolean) => <ClientProvider value={{ client: demo.client, mode: "demo", label: "Fixture" }}><QueryClientProvider client={queries}><AutomationProvider>{showMenu ? <Opener /> : null}</AutomationProvider></QueryClientProvider></ClientProvider>;
  const view = render(tree(true));
  fireEvent.click(body().getByRole("button", { name: "Open scripts" }));
  fireEvent.click(await body().findByRole("button", { name: /Resize source/ }));
  await waitFor(() => body().getByLabelText("Script source"));
  fireEvent.change(source(), { target: { value: "// dirty resize draft\n" } });
  view.rerender(tree(false));
  expect(source().value.replace(/\r\n/g, "\n")).toBe("// dirty resize draft\n");
  expect((body().getByRole("button", { name: "Save source" }) as HTMLButtonElement).disabled).toBe(false);
});

test("source authoring preserves CRLF and history without a Run action", async () => {
  const demo = createDemoBackend({ validate: true });
  const { session } = await demo.client.sessions.create({ title: "Authoring" });
  const original = "throw new Error('never execute');\r\n// 😀\0\r\n";
  const script = await demo.client.automation.scripts.create({ sessionId: session.id, name: "Exact source", source: original, manifest });
  mount(demo.client, session.id);
  fireEvent.click(await body().findByRole("button", { name: /Exact source/ }));
  await waitFor(() => editor().getByText("Revision 1"));
  expect(body().queryByRole("button", { name: /^Run/ })).toBeNull();
  expect(body().getByText(/Execution is unavailable/)).toBeTruthy();
  fireEvent.change(body().getByLabelText("Script name"), { target: { value: "Renamed" } });
  fireEvent.click(body().getByRole("button", { name: "Save source" }));
  await waitFor(() => editor().getByText("Revision 2"));
  expect((await demo.client.automation.scripts.get({ scriptId: script.id })).source).toBe(original);
  fireEvent.click(body().getByRole("button", { name: "View revision" }));
  await waitFor(() => body().getByText(/Read-only history/));
  expect(source().readOnly).toBe(true);
  expect((body().getByLabelText("Script name") as HTMLInputElement).value).toBe("Exact source");
});

test("another client's edit preserves a dirty draft and stale saves conflict", async () => {
  const demo = createDemoBackend({ validate: true });
  const { session } = await demo.client.sessions.create({ title: "Conflict" });
  const script = await demo.client.automation.scripts.create({ sessionId: session.id, name: "Contended", source: "// base\r\n", manifest });
  mount(demo.client, session.id);
  fireEvent.click(await body().findByRole("button", { name: /Contended/ }));
  await waitFor(() => body().getByLabelText("Script source"));
  fireEvent.change(source(), { target: { value: "// my draft\n" } });
  await demo.client.automation.scripts.update({ scriptId: script.id, expectedRevision: 1, name: script.name, source: "// other client\r\n", manifest });
  fireEvent.click(body().getByRole("button", { name: "Save source" }));
  await body().findByText(/This script changed elsewhere/);
  expect(source().value.replace(/\r\n/g, "\n")).toBe("// my draft\n");
  expect((await demo.client.automation.scripts.get({ scriptId: script.id })).source).toBe("// other client\r\n");
  fireEvent.click(body().getByRole("button", { name: "Reload current and discard draft" }));
  await waitFor(() => editor().getByText("Revision 2"));
  expect(source().value.replace(/\r\n/g, "\n")).toBe("// other client\n");
});

test("a forbidden delete stays visible as a refusal and preserves source", async () => {
  const demo = createDemoBackend({ validate: true });
  const { session } = await demo.client.sessions.create({ title: "Read and edit" });
  const script = await demo.client.automation.scripts.create({ sessionId: session.id, name: "Protected", source: "// exact\r\n", manifest });
  const client = createLocalClient((request) => request.method === "automation.scripts.delete" ? Promise.resolve({ ok: false, error: { code: "session_forbidden", message: "Session Admin permission required", details: null } }) : demo.dispatch(request));
  clients.push(demo.client);
  mount(client, session.id);
  fireEvent.click(await body().findByRole("button", { name: /Protected/ }));
  fireEvent.click(await body().findByRole("button", { name: "Delete script" }));
  fireEvent.click(body().getByRole("button", { name: "Confirm delete" }));
  await body().findByText("Session Admin permission required");
  expect((await demo.client.automation.scripts.get({ scriptId: script.id })).source).toBe("// exact\r\n");
  expect(source().readOnly).toBe(false);
});
