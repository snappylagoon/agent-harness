// Live: plugin data (docs/PLUGIN_DATA.md) in the real desktop app (Tauri shell, WebView2). A real model on Bedrock, the AWS profile of the terminal.
// The app's own sidecar serves the notes-data collection (config/plugins.desktop.yaml, `apiAllow`). Facts come from the wire and from the WebView2 page, never from
// the agent's words:
//   1 the collection is served to the page's own token.      2 REST create, PATCH, stale PATCH is 409.
//   3 a browser EventSource INSIDE the WebView2 page (stream ticket, no Authorization header) sees a create made through REST, and an update (the browser path).
//   4 the agent, asked in plain words, creates a note through the REST route with its shell; the note exists, and the page's EventSource saw it arrive.
// What the tree does not serve yet (no REST route for files, vector search or reactions) is printed by the opt-in script scripts/PluginDataLive.ts (SKIP lines), not hidden here.
import { NOTES_COLLECTION, NOTES_PLUGIN } from "@agent-harness/plugin-notes-data";

import { call, restOf, sseOf } from "../../scripts/PluginDataLive";
import { connect, driveUntil, openLiveChat, runLiveSpec } from "./Live";
import { assert, launch, newRun } from "./Steps";

const params = { plugin: NOTES_PLUGIN, collection: NOTES_COLLECTION };

await runLiveSpec("plugin-data", async (checks, live) => {
  const run = newRun("plugin-data");
  live.dumpTo = run.root;
  const desktop = await launch("plugin-data", run);
  const page = desktop.page;
  const app = await connect(page);
  const wire = { base: app.baseUrl, token: app.token };
  const route = (name: string, extra: Record<string, string> = {}): { verb: string; path: string } => {
    const found = restOf(name, { ...params, ...extra });
    assert(found !== null, `the catalogue has no REST method ${name}`);
    return found;
  };
  let id = "";
  let version = 0;

  await checks.check("the notes-data collection is served to the page's token", async () => {
    const listed = await call(wire, route("plugin_data.collections").verb, route("plugin_data.collections").path);
    assert.equal(listed.status, 200, JSON.stringify(listed.json));
    assert(JSON.stringify(listed.json).includes(`${NOTES_COLLECTION}`), `no ${NOTES_COLLECTION} in ${JSON.stringify(listed.json).slice(0, 300)}`);
  });

  // The EventSource lives in the WebView2 page: a ticket first (a browser cannot send a header), then the stream; every frame is kept in window.__pd.
  await checks.check("a browser EventSource in the WebView2 page opens with a stream ticket", async () => {
    const sse = sseOf("plugin_data.subscribe", params);
    assert(sse !== null, "the catalogue has no SSE route for plugin_data.subscribe");
    await page.evaluate(
      async ({ base, token, path }) => {
        const w = window as unknown as { __pd: { frames: { id: string; event: string; data: string }[]; open: boolean; error: string } };
        w.__pd = { frames: [], open: false, error: "" };
        const ticket = ((await (await fetch(`${base}${path}/ticket`, { method: "POST", headers: { Authorization: `Bearer ${token}` } })).json()) as { data: { ticket: string } }).data.ticket;
        const source = new EventSource(`${base}${path}?ticket=${encodeURIComponent(ticket)}`);
        source.onopen = () => { w.__pd.open = true; };
        source.onerror = () => { w.__pd.error = "error"; };
        const keep = (event: MessageEvent): void => { w.__pd.frames.push({ id: event.lastEventId, event: event.type, data: String(event.data) }); };
        for (const kind of ["create", "update", "delete", "message"]) source.addEventListener(kind, keep as EventListener);
      },
      { base: app.baseUrl, token: app.token, path: sse },
    );
    await page.waitForFunction(() => (window as unknown as { __pd: { open: boolean } }).__pd.open, undefined, { timeout: 20_000 });
  });
  const seen = async (needle: string): Promise<boolean> =>
    await page.evaluate((text) => (window as unknown as { __pd: { frames: { data: string }[] } }).__pd.frames.some((one) => one.data.includes(text)), needle);

  await checks.check("REST create answers 201; the page's EventSource sees it", async () => {
    const made = await call(wire, route("plugin_data.create").verb, route("plugin_data.create").path, { data: { title: "webview2 note", body: "made through REST" } });
    assert.equal(made.status, 201, JSON.stringify(made.json));
    id = made.json.data.id ?? made.json.data.record?.id;
    version = made.json.data.version ?? made.json.data.record?.version;
    assert(typeof id === "string" && id !== "", `no id in ${JSON.stringify(made.json)}`);
    await page.waitForFunction((text) => (window as unknown as { __pd: { frames: { data: string }[] } }).__pd.frames.some((one) => one.data.includes(text)), id, { timeout: 30_000 });
  });
  await checks.check("PATCH with the version read is 200 and the page sees the update; a stale PATCH is 409", async () => {
    const one = route("plugin_data.update", { id });
    const ok = await call(wire, one.verb, one.path, { data: { title: "webview2 note v2" }, version });
    assert.equal(ok.status, 200, JSON.stringify(ok.json));
    await page.waitForFunction(() => (window as unknown as { __pd: { frames: { event: string }[] } }).__pd.frames.some((one) => one.event === "update"), undefined, { timeout: 30_000 });
    const stale = await call(wire, one.verb, one.path, { data: { title: "stale" }, version });
    assert.equal(stale.status, 409, JSON.stringify(stale.json));
  });

  await checks.check("the agent creates a note through the REST route with its shell (a real Bedrock turn); the note exists and the page saw it", async () => {
    await openLiveChat(page, app, live, { title: "plugin data chat" });
    const create = route("plugin_data.create");
    const command = `curl -s -X ${create.verb} "${app.baseUrl}${create.path}" -H "Authorization: Bearer ${app.token}" -H "Content-Type: application/json" -d '{"data":{"title":"agent-made note","body":"written by the agent"}}'`;
    await page.getByRole("textbox", { name: "Message", exact: true }).fill(`Run this one shell command exactly as written, then reply with just the word done: ${command}`);
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await driveUntil(page, app, live, "the agent-made note in the collection", async () => await seen("agent-made note"), { timeoutMs: 240_000 });
    const list = route("plugin_data.list");
    const listed = await call(wire, list.verb, list.path);
    assert(JSON.stringify(listed.json).includes("agent-made note"), `not in the list: ${JSON.stringify(listed.json).slice(0, 300)}`);
  });
});
