import { nativeApiGlobals } from "./NativeApiGlobals";
import { cleanup as cleanupDom, fireEvent, render, releaseDom, waitFor, within } from "./Dom";
import { afterEach, expect, test } from "bun:test";
import { createClient } from "@agent-harness/client-sdk/index";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { createQueryClient, QueryClientProvider } from "@agent-harness/app/client/Query";
import { AutomationDialog } from "@agent-harness/app/features/automation/AutomationDialog";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import { ANN, cleanup, startServer } from "../api/Support";
import { createHash } from "node:crypto";

releaseDom();
Object.assign(globalThis, nativeApiGlobals);
afterEach(async () => { cleanupDom(); await cleanup(); });

test.each([true, false])("ordinary person consent UI uses real REST and respects server Admin=%s", async admin => {
  const access = new OwnerOnly(); access.canAdmin = () => admin;
  const running = await startServer({ access }); const { session } = await running.host.createSession({ caller: ANN });
  // Only a controller-reference fixture; no native page/browser/model is launched by this UI test.
  running.host.browserAutomationRelay.bindController({ controllerInstanceId: "ordinary_ui_fixture", controllerEpoch: 1 });
  const client = createClient({ baseUrl: running.url, token: "agha_ann_secret" });
  try {
    render(<ClientProvider value={{ client, mode: "browser", label: "Disposable consent API" }}><QueryClientProvider client={createQueryClient()}><AutomationDialog sessionId={session.id} onClose={() => {}} /></QueryClientProvider></ClientProvider>);
    const body = within(document.body); fireEvent.click(body.getByRole("tab", { name: "Browser consent" }));
    const origins = await body.findByLabelText("Approved origins"); fireEvent.change(origins, { target: { value: "https://example.com" } });
    await waitFor(() => expect((body.getByRole("button", { name: "Review consent" }) as HTMLButtonElement).disabled).toBe(false));
    fireEvent.submit(body.getByRole("button", { name: "Review consent" }).closest("form")!);
    fireEvent.click(body.getByRole("button", { name: "Approve browser access" }));
    if (!admin) {
      await body.findByText(/you may view this session but not admin it/);
      expect((await running.host.listBrowserGrants({ caller: ANN, sessionId: session.id })).items).toEqual([]);
    } else {
      const revoke = await body.findByRole("button", { name: "Revoke consent" });
      expect((await running.host.listBrowserGrants({ caller: ANN, sessionId: session.id })).items[0]).toMatchObject({ origins: ["https://example.com"], screenshots: false, state: "approved" });
      fireEvent.click(revoke);
      await waitFor(async () => expect((await running.host.listBrowserGrants({ caller: ANN, sessionId: session.id })).items[0]?.state).toBe("revoked"));
    }
  } finally { cleanupDom(); await client.close(); }
}, 20000);
test("the editor saves exact source over real REST and shows the server's Admin delete refusal", async () => {
  const access = new OwnerOnly();
  access.canAdmin = () => false;
  const running = await startServer({ access });
  const { session } = await running.host.createSession({ caller: ANN });
  const original = "// source stays exact\r\nthrow new Error('never execute');\r\n";
  const script = await running.host.createAutomationScript({ caller: ANN, sessionId: session.id, name: "Real transport", source: original, manifest: { apiVersion: 1, language: "typescript" } });
  const client = createClient({ baseUrl: running.url, token: "agha_ann_secret" });
  try {
    render(<ClientProvider value={{ client, mode: "browser", label: "Disposable API" }}><QueryClientProvider client={createQueryClient()}><AutomationDialog sessionId={session.id} onClose={() => {}} /></QueryClientProvider></ClientProvider>);
    const body = within(document.body);
    fireEvent.click(await body.findByRole("button", { name: /Real transport/ }));
    const input = await body.findByLabelText("Script name");
    fireEvent.change(input, { target: { value: "Renamed over REST" } });
    fireEvent.click(body.getByRole("button", { name: "Save source" }));
    await waitFor(() => within(body.getByRole("region", { name: "Script editor" })).getByText("Revision 2"));
    expect((await running.host.getAutomationScript({ caller: ANN, scriptId: script.id })).source).toBe(original);
    fireEvent.click(body.getByRole("button", { name: "Delete script" }));
    fireEvent.click(body.getByRole("button", { name: "Confirm delete" }));
    await body.findByText(/you may view this session but not admin it/);
    expect((await running.host.getAutomationScript({ caller: ANN, scriptId: script.id })).revision).toBe(2);
  } finally { await client.close(); }
}, 20000);
test("capture UI reads verified real REST PNG bytes while server Run permission still refuses attachment promotion", async () => {
  const access = new OwnerOnly(); access.canRun = () => false;
  const running = await startServer({ access }); const { session } = await running.host.createSession({ caller: ANN });
  const png = Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAusB9Y9Zl1sAAAAASUVORK5CYII=", "base64"), sha256 = createHash("sha256").update(png).digest("hex");
  // Seed a synthetic stored manifest only; this UI fixture does not claim native browser execution.
  await running.host.withEnv(async env => {
    const blob = await env.files!.put({ tenant: "default", data: png, sha256, maxBytes: png.length });
    await env.uow.browserAutomation.add({ kind: "capture", id: "capture_ui_fixture", tenant: "default", sessionId: session.id, callerId: ANN.id, requestId: "capture_ui_fixture", revision: 1, createdAt: Date.now(), updatedAt: Date.now(), pageId: "page_ui_fixture", actionId: "action_ui_fixture", nativeRelease: "released", identity: { tenant: "default", sessionId: session.id, paneId: "pane_ui_fixture", instanceId: "instance_ui_fixture", controllerInstanceId: "controller_ui_fixture", controllerEpoch: 1, leaseEpoch: 1, grantId: "grant_ui_fixture", expiresAt: Date.now() + 60000 }, candidate: { artifactId: "png_ui_fixture", sha256, bytes: png.length, width: 1, height: 1, mediaType: "image/png" }, state: { phase: "ready", blobKey: blob.key } });
  });
  const client = createClient({ baseUrl: running.url, token: "agha_ann_secret" });
  const create = URL.createObjectURL, revoke = URL.revokeObjectURL; let created = 0;
  URL.createObjectURL = () => `blob:verified-rest-${created++}`; URL.revokeObjectURL = () => {};
  try {
    render(<ClientProvider value={{ client, mode: "browser", label: "Disposable PNG API" }}><QueryClientProvider client={createQueryClient()}><AutomationDialog sessionId={session.id} onClose={() => {}} /></QueryClientProvider></ClientProvider>);
    const body = within(document.body); fireEvent.click(body.getByRole("tab", { name: "Browser captures" })); fireEvent.click(await body.findByRole("button", { name: /PNG 1 × 1/ }));
    await body.findByRole("img", { name: "Saved browser viewport capture" }); expect(created).toBe(2);
    expect((await running.host.readBrowserCapture({ caller: ANN, captureId: "capture_ui_fixture" })).data).toEqual(new Uint8Array(png));
    fireEvent.click(body.getByRole("button", { name: "Attach to session" })); await body.findByText(/you may view this session but not run it/);
    expect(await running.host.listFiles({ caller: ANN, sessionId: session.id })).toHaveLength(0);
  } finally { cleanupDom(); URL.createObjectURL = create; URL.revokeObjectURL = revoke; await client.close(); }
}, 20000);
