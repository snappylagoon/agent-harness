// Plugin data (docs/PLUGIN_DATA.md) in the real managed desktop app, driven through Windows UI Automation (scripts/browser-live/Drive.ps1, as scripts/BrowserLive.ts does).
//   bun run app:desktop:local:build ; aws sso login --profile root-dev (the person, never this spec) ; bun scripts/RunWebview2.ts PluginData
// The shell refuses the CDP attach (WEBVIEW2_* overrides) in every normal build, and the managed app keeps its engine address and token private; the agent's shell has an
// environment without secrets. So the spec has no REST, SDK or CDP route into the app and the agent has none either: the checks that call the routes (a note over REST, the
// file routes, the vector search, a reaction that wakes an agent) cannot run here and are printed as SKIP with that reason; they run in scripts/PluginDataLive.ts (a host of its own).
// What this spec proves is what the database of the real app shows (opened read only): the app started with config/plugins.desktop.yaml registered notes-data/notes and the
// plugin data tables, the catalogue serves the routes the other checks need, and a real Haiku turn through the window ran. PENDING (exit 0) off Windows, without the managed
// build, or without a valid AWS login of root-dev. A step over 10 minutes prints `STALE`; the app is stopped by pid at the end in every case.
import { join } from "node:path";

import { NOTES_COLLECTION, NOTES_PLUGIN } from "@agent-harness/plugin-notes-data";

import { restOf } from "../../scripts/PluginDataLive";
import { MANAGED_BUILD_HINT, managedDesktopExe } from "./support/Desktop";
import { killTree } from "./support/Process";
import { AWS_PROFILE, ROOT, awsLoginValid, log, person, query, sleep, startManaged } from "./support/Uia";

const HAIKU_BUTTON = "Claude Haiku 5.5";
const LIMIT_MS = 10 * 60_000;
/** The routes the SKIPped checks need: the catalogue names them, the spec never writes a path. */
const ROUTES = ["plugin_data.create", "plugin_data.files.put", "plugin_data.files.get", "plugin_data.files.delete", "plugin_data.vector_search", "plugin_data.reactions.create"] as const;
const TABLES = ["plugin_records", "plugin_files", "plugin_vectors", "plugin_reactions", "plugin_reaction_deliveries"] as const;

if (process.platform !== "win32") { console.log("PENDING plugin-data: WebView2 runs on Windows only"); process.exit(0); }
const exe = managedDesktopExe();
if (exe === null) { console.log(`PENDING plugin-data: ${MANAGED_BUILD_HINT}`); process.exit(0); }
if (!(await awsLoginValid())) { console.log(`PENDING plugin-data: the AWS login of ${AWS_PROFILE} is not valid; the person must run: aws sso login --profile ${AWS_PROFILE}`); process.exit(0); }

let failed = 0;
let n = 0;
const begin = Date.now();
const check = (name: string, ok: boolean | "skip", detail = ""): void => {
  n += 1;
  const seconds = Math.round((Date.now() - begin) / 1000);
  if (ok === "skip") console.log(`SKIP ${n} ${name} (${seconds}s): ${detail}`);
  else if (ok) console.log(`ok ${n} ${name} (${seconds}s)`);
  else { failed += 1; console.log(`fail ${n} ${name} (${seconds}s): ${detail}`); }
};

const NO_ROUTE = "the managed app keeps its engine address and token private and the agent's shell has no secrets: no route into the app (scripts/PluginDataLive.ts runs this check on a host of its own)";
let pid = 0;
const limit = setTimeout(() => { console.error(`STALE: spec plugin-data ran over ${LIMIT_MS / 60_000} minutes`); if (pid !== 0) killTree(pid); process.exit(1); }, LIMIT_MS);
try {
  check("the catalogue serves the routes of plugin data", ROUTES.every((name) => restOf(name, { plugin: NOTES_PLUGIN, collection: NOTES_COLLECTION, id: "x", field: "attachment", session: "x" }) !== null), `missing: ${ROUTES.filter((name) => restOf(name) === null).join(", ")}`);
  const app = await startManaged(exe, join(ROOT, "config/plugins.desktop.yaml"));
  pid = app.pid;
  await sleep(Number(process.env["AGH_UIA_SETTLE_S"] ?? "45") * 1000);
  const me = person(pid);
  await me.drive("NewChat", { Text: "Reply with the single word ready.", Model: HAIKU_BUTTON });
  const turnEnded = async (): Promise<boolean> => query(app.data, "select 1 from session_turns where ended_at is not null limit 1").length > 0;
  for (let waited = 0; !(await turnEnded()); waited += 2) {
    if (waited > 300) throw new Error("STALE: the first Haiku turn did not end in 5 minutes");
    if (waited % 30 === 0) log(`waiting for the first turn: ${waited}s`);
    await sleep(2_000);
  }
  check("a real Haiku turn ran through the window", true);
  const collections = query<{ n: number }>(app.data, "select count(*) as n from plugin_collections where plugin = ? and name = ?", NOTES_PLUGIN, NOTES_COLLECTION)[0]!.n;
  check(`the app registered ${NOTES_PLUGIN}/${NOTES_COLLECTION} (plugin_collections)`, collections === 1, `rows: ${collections}`);
  const present = new Set(query<{ name: string }>(app.data, "select name from sqlite_master where type = 'table'").map((row) => row.name));
  check("the plugin data tables exist", TABLES.every((name) => present.has(name)), `missing: ${TABLES.filter((name) => !present.has(name)).join(", ")}`);
  check("a note is created over REST and exists in the table", "skip", NO_ROUTE);
  check("a file is put, read and deleted through plugin_data.files", "skip", NO_ROUTE);
  check("a search through plugin_data.vector_search finds the note", "skip", NO_ROUTE);
  check("an agent_wake reaction wakes a session that writes a derived note without an approval ask", "skip", NO_ROUTE);
} catch (error) {
  check("the spec ran to its end", false, error instanceof Error ? error.message : String(error));
} finally {
  clearTimeout(limit);
  if (pid !== 0) { killTree(pid); log(`managed desktop app pid ${pid} stopped`); }
}
console.log(failed === 0 ? "PASS" : "FAIL");
process.exit(failed === 0 ? 0 : 1);
