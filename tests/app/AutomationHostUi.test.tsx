import { nativeApiGlobals } from "./NativeApiGlobals";
import { cleanup as cleanupDom, fireEvent, render, releaseDom, waitFor, within } from "./Dom";
import { afterEach, expect, test } from "bun:test";
import { createClient } from "@agent-harness/client-sdk/index";
import { ClientProvider } from "@agent-harness/app/client/ClientProvider";
import { createQueryClient, QueryClientProvider } from "@agent-harness/app/client/Query";
import { AutomationDialog } from "@agent-harness/app/features/automation/AutomationDialog";
import { OwnerOnly } from "@agent-harness/sessions/Access";
import { ANN, cleanup, startServer } from "../api/Support";

releaseDom();
Object.assign(globalThis, nativeApiGlobals);
afterEach(async () => { cleanupDom(); await cleanup(); });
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
