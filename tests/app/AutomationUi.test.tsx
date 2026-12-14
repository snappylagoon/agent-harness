import { cleanup, fireEvent, render, releaseDom, waitFor, within } from "./Dom";
import { afterEach, expect, test } from "bun:test";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { createQueryClient, QueryClientProvider, keys } from "@agent-harness/app/client/Query";
import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { AutomationDialog } from "@agent-harness/app/features/automation/AutomationDialog";
import { AutomationProvider, useOpenAutomation } from "@agent-harness/app/features/automation/AutomationProvider";
import { useBusInvalidation } from "@agent-harness/app/features/events/useBusInvalidation";
import { createLocalClient, type AgentClient } from "@agent-harness/client-sdk";
import { createHash } from "node:crypto";
import { METHODS, toWire } from "@agent-harness/protocol";

releaseDom();
const clients: AgentClient[] = [];
afterEach(async () => { cleanup(); await Promise.all(clients.splice(0).map((client) => client.close())); });
function Refresh() { useBusInvalidation(); return null; }
function mount(client: AgentClient, sessionId: string) {
  clients.push(client);
  const queries = createQueryClient();
  return Object.assign(render(<ClientProvider value={{ client, mode: "demo", label: "Fixture" }}><QueryClientProvider client={queries}><Refresh /><AutomationDialog sessionId={sessionId} onClose={() => {}} /></QueryClientProvider></ClientProvider>), { queries });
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
test("browser captures tab preserves exact dirty source when returning to the editor", async () => {
  const demo = createDemoBackend({ validate: true }); const { session } = await demo.client.sessions.create({ title: "Capture tabs" });
  const script = await demo.client.automation.scripts.create({ sessionId: session.id, name: "Retained draft", source: "// exact\r\n", manifest });
  mount(demo.client, session.id); fireEvent.click(await body().findByRole("button", { name: /Retained draft/ }));
  const input = await body().findByLabelText("Script source"); fireEvent.change(input, { target: { value: "// exact\n// unsaved" } });
  fireEvent.click(body().getByRole("tab", { name: "Browser captures" })); await body().findByText("No browser captures yet.");
  fireEvent.click(body().getByRole("tab", { name: /Scripts/ })); expect(source().value.replace(/\r\n/g, "\n")).toBe("// exact\n// unsaved");
  fireEvent.click(body().getByRole("button", { name: "Save source" })); await waitFor(() => editor().getByText("Revision 2"));
  expect((await demo.client.automation.scripts.get({ scriptId: script.id })).source).toBe("// exact\r\n// unsaved");
});
const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=", "base64");
async function captureFixture(boundary: "valid" | "foreign" | "corrupt" = "valid") {
  const demo = createDemoBackend({ validate: true }); clients.push(demo.client);
  const { session } = await demo.client.sessions.create({ title: "Synthetic PNG UI fixture" }); let reads = 0, promotions = 0; let currentBoundary = boundary;
  const row = { id: "capture_fixture", session_id: session.id, page_id: "page_fixture", action_id: "action_fixture", artifact_id: "png_fixture", sha256: createHash("sha256").update(png).digest("hex"), bytes: png.length, width: 1, height: 1, media_type: "image/png", created_at: Date.now() };
  const client = createLocalClient(async request => {
    if (request.method === "browser.captures.list") return { items: [row] };
    if (request.method === "browser.captures.get") return { ...row, ...(currentBoundary === "foreign" ? { session_id: "foreign_session" } : {}) };
    if (request.method === "browser.captures.read") { reads++; const data = Buffer.from(png); if (currentBoundary === "corrupt") data[data.length - 1] = 0; return { status: 200, contentType: "application/octet-stream", contentLength: data.length, body: new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(data); controller.close(); } }) }; }
    if (request.method === "browser.captures.promote") { promotions++; return toWire(METHODS["files.attach"].result, await demo.client.files.attach({ sessionId: session.id, name: "explicit-capture.png" }, png, { contentType: "image/png" })); }
    return demo.dispatch(request);
  });
  return { client, demo, session, reads: () => reads, promotions: () => promotions, setBoundary: (next: typeof boundary) => { currentBoundary = next; } };
}
test("verified PNG preview owns/revokes its URLs and attachment promotion requires the explicit button", async () => {
  const f = await captureFixture(); const create = URL.createObjectURL, revoke = URL.revokeObjectURL; const created: string[] = [], revoked: string[] = [], types: string[] = [];
  URL.createObjectURL = blob => { const url = `blob:owned-capture-${created.length}`; created.push(url); types.push(blob instanceof Blob ? blob.type : "media-source"); return url; }; URL.revokeObjectURL = url => { revoked.push(url); };
  try {
    mount(f.client, f.session.id); fireEvent.click(body().getByRole("tab", { name: "Browser captures" })); fireEvent.click(await body().findByRole("button", { name: /PNG 1 \u00d7 1/ }));
    await body().findByRole("img", { name: "Saved browser viewport capture" }); expect(types.slice(-2)).toEqual(["image/png", "application/octet-stream"]); expect(f.promotions()).toBe(0);
    fireEvent.click(body().getByRole("button", { name: "Attach to session" })); await body().findByText(/Attached to this session/); expect(f.promotions()).toBe(1);
    expect((await f.demo.client.files.list({ sessionId: f.session.id })).items).toHaveLength(1);
    fireEvent.click(body().getByRole("tab", { name: /Scripts/ })); await waitFor(() => { if (!created.every(url => revoked.includes(url))) throw new Error("object URL retained"); });
  } finally { cleanup(); URL.createObjectURL = create; URL.revokeObjectURL = revoke; }
});
test.each(["foreign", "corrupt"] as const)("capture preview refuses %s response before showing a raster", async boundary => {
  const f = await captureFixture(boundary); mount(f.client, f.session.id);
  fireEvent.click(body().getByRole("tab", { name: "Browser captures" })); fireEvent.click(await body().findByRole("button", { name: /PNG 1 \u00d7 1/ }));
  await body().findByText(boundary === "foreign" ? "Capture is unavailable in this session." : "Capture PNG bytes do not match the stored manifest.");
  expect(body().queryByRole("img")).toBeNull(); expect(f.reads()).toBe(boundary === "foreign" ? 0 : 1); expect(f.promotions()).toBe(0);
});
test("preview releases its first object URL if allocating the download URL fails", async () => {
  const f = await captureFixture(); const create = URL.createObjectURL, revoke = URL.revokeObjectURL; let allocations = 0; const revoked: string[] = [];
  URL.createObjectURL = () => { if (allocations++ === 0) return "blob:partial-preview"; throw new Error("Download URL allocation refused"); }; URL.revokeObjectURL = url => { revoked.push(url); };
  try {
    mount(f.client, f.session.id); fireEvent.click(body().getByRole("tab", { name: "Browser captures" })); fireEvent.click(await body().findByRole("button", { name: /PNG 1 \u00d7 1/ }));
    await body().findByText("Download URL allocation refused"); expect(revoked).toEqual(["blob:partial-preview"]); expect(body().queryByRole("img")).toBeNull();
  } finally { cleanup(); URL.createObjectURL = create; URL.revokeObjectURL = revoke; }
});
test("refreshed foreign capture metadata revokes the existing PNG preview before displaying the refusal", async () => {
  const f = await captureFixture(); const create = URL.createObjectURL, revoke = URL.revokeObjectURL; const created: string[] = [], revoked: string[] = [];
  URL.createObjectURL = () => { const url = `blob:refresh-${created.length}`; created.push(url); return url; }; URL.revokeObjectURL = url => { revoked.push(url); };
  try {
    const view = mount(f.client, f.session.id); fireEvent.click(body().getByRole("tab", { name: "Browser captures" })); fireEvent.click(await body().findByRole("button", { name: /PNG 1 \u00d7 1/ }));
    await body().findByRole("img", { name: "Saved browser viewport capture" }); f.setBoundary("foreign");
    await view.queries.invalidateQueries({ queryKey: keys.browser.capture(f.session.id, "capture_fixture") });
    await body().findByText("Capture is unavailable in this session.");
    expect(body().queryByRole("img")).toBeNull(); expect(created.every(url => revoked.includes(url))).toBe(true); expect(f.reads()).toBe(1);
  } finally { cleanup(); URL.createObjectURL = create; URL.revokeObjectURL = revoke; }
});
