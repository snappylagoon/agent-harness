import { createHash, randomUUID } from "node:crypto";
import { existsSync, readFileSync, realpathSync, statSync } from "node:fs";
import { basename, isAbsolute, join, dirname } from "node:path";

import { DEFAULT_PROJECT_AGENT, agentDisplayName } from "@agent-harness/core/Projects";
import { HARNESS_NAME } from "@agent-harness/core/Identity";

import { SessionTurnState } from "@agent-harness/sessions/Authoring";
import { ROOT, exec, log, person, query, sleep } from "./support/Uia";
import { watchComposerErrors } from "./support/ComposerMonitor";
import { cleanupComposer } from "./support/ComposerCleanup";

// Attach only: the owning launcher supplies identities from its explicit test launch.
// Automatic Quit requires independently verified membership in the named owned launch job.
function required(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`Missing ${name}; see docs/WEBVIEW2_TESTS.md`);
  return value;
}
function assert(ok: unknown, message: string): asserts ok {
  if (!ok) throw new Error(message);
}
type Turn = { id: string; state: string; ended_at: number | null; model: string | null; tool_calls_count: number; harness: string | null; session_type: string; parent_session_id: string | null; session_id: string; snapshot: string; labels: string };
type Message = { role?: string; content?: { kind?: string; text?: string }[] };
const textOf = (message: Message): string => (message.content ?? []).filter(part => part.kind === "text").map(part => part.text ?? "").join("\n");

assert(process.platform === "win32", "Native composer requires Windows");
assert(required("AGH_UIA_COMPOSER_LIVE") === "1", "One live composer request needs AGH_UIA_COMPOSER_LIVE=1");
const pidText = required("AGH_UIA_PID"), birth = required("AGH_UIA_STARTED_AT");
assert(/^[1-9][0-9]{0,9}$/.test(pidText) && Number.isSafeInteger(Number(pidText)), "Invalid test PID");
assert(/^[1-9][0-9]{9,19}$/.test(birth), "Invalid retained process birth time");
const exeInput = required("AGH_UIA_EXE"), dataInput = required("AGH_UIA_DATA");
assert(isAbsolute(exeInput) && isAbsolute(dataInput), "Test executable and data paths must be absolute");
const exe = realpathSync.native(exeInput), data = realpathSync.native(dataInput);
assert(basename(exe).toLowerCase() === "agent-harness-app.exe", "Compiled test executable required");
const slash = (path: string): string => {
  const prefix = String.fromCharCode(92, 92, 63, 92);
  return (path.startsWith(prefix) ? path.slice(4) : path).replaceAll(String.fromCharCode(92), "/").replace(/\/$/, "").toLowerCase();
};
const expectedDigest = required("AGH_UIA_EXE_SHA256");
assert(/^[a-f0-9]{64}$/.test(expectedDigest), "Expected executable digest must come from the successful build inventory");
assert(createHash("sha256").update(readFileSync(exe)).digest("hex") === expectedDigest, "Compiled test executable differs from the retained build");
const activeInput = required("AGH_UIA_ACTIVE_DATA");
assert(isAbsolute(activeInput), "Retain the active desktop's data-root path separately");
const active = slash(realpathSync.native(activeInput)), testData = slash(data);
assert(testData !== active && !testData.startsWith(active + "/") && !active.startsWith(testData + "/"), "Test data must be separate from active desktop data");
for (const name of ["APPDATA", "LOCALAPPDATA"]) {
  const base = process.env[name];
  if (base) assert(testData !== slash(join(base, "com.agentharness.desktop")), "Default desktop data refused");
}
const launchLog = required("AGH_UIA_LAUNCH_LOG");
assert(isAbsolute(launchLog) && statSync(launchLog).size <= 262144, "Bounded retained startup log required");
const launchLines = readFileSync(launchLog, "utf8").split(/\r?\n/);
function launchLine(prefix: string): string {
  const found = launchLines.filter(line => line.startsWith(prefix));
  assert(found.length === 1, `Missing/ambiguous launch evidence: ${prefix}`);
  return found[0]!.slice(prefix.length);
}
const proof = JSON.parse(launchLine("MANAGED_MAIN_PROFILE ")) as {
  kind: string; origin: string; windowHandle: string; userDataFolder: string;
  app: { pid: number; createdAt: string }; browser: { pid: number; createdAt: string };
};
assert(proof.kind === "managed_main_profile_verified" && ["http://tauri.localhost", "tauri://localhost"].includes(proof.origin), "Released compiled main view evidence required");
assert(proof.app.pid === Number(pidText) && proof.app.createdAt === birth && /^[1-9][0-9]{0,18}$/.test(proof.windowHandle), "Main-view launch identity mismatch");
assert(Number.isInteger(proof.browser.pid) && proof.browser.pid > 0 && proof.browser.pid !== proof.app.pid && /^[1-9][0-9]{9,19}$/.test(proof.browser.createdAt), "Browser birth evidence missing");
assert(slash(realpathSync.native(proof.userDataFolder)) === slash(join(data, "webview")), "Main view is not bound to this test data root");
const model = required("AGH_E2E_MODEL"), effort = required("AGH_UIA_EFFORT");
assert(/^[^: ]+:[^ ]+$/.test(model) && ["Low", "Medium", "High", "Minimal", "None", "Max"].includes(effort), "Exact qualified model and displayed effort required");
const scope = { AppPath: exe, AppStartedAt: birth, WindowHandle: proof.windowHandle, BrowserPid: String(proof.browser.pid), BrowserStartedAt: proof.browser.createdAt, Model: model, Effort: effort, Assistant: agentDisplayName(DEFAULT_PROJECT_AGENT) };
const me = person(Number(pidText));
let monitor: Awaited<ReturnType<typeof watchComposerErrors>> | undefined;
const failures: unknown[] = [];
let owned = false;
let ownership: Record<string, string> = {};
try {
  if (process.env.AGH_UIA_OWNED_FLOW === "1") {
    const job = required("AGH_UIA_OWNED_JOB"), owner = required("AGH_UIA_LAUNCH_OWNER"), ownerBirth = required("AGH_UIA_LAUNCH_OWNER_BIRTH");
    const verified = await exec(["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
      join(ROOT, "scripts/browser-live/ComposerOwnership.ps1"), "-Verify", "-JobName", job, "-OwnerId", owner, "-OwnerBirth", ownerBirth,
      "-TargetId", pidText, "-TargetBirth", birth, "-WebviewId", String(proof.browser.pid), "-WebviewBirth", proof.browser.createdAt, "-CallerId", String(process.pid)], 15_000);
    assert(verified.code === 0 && verified.out.trim() === "COMPOSER_OWNERSHIP verified", "Named owned launch membership not proven; automatic Quit refused");
    ownership = { OwnedJob: job, LaunchOwner: owner, LaunchOwnerBirth: ownerBirth };
    owned = true;
  }
  monitor = await watchComposerErrors(pidText, scope);
  const observedScope = { ...scope, ...monitor.authority };
  if (owned) {
    const readinessDeadline = Date.now() + 45_000;
    for (;;) {
      monitor.healthy();
      assert(statSync(launchLog).size <= 262144, "Startup receipt grew beyond its bound");
      const ready = readFileSync(launchLog, "utf8").split(/\r?\n/).filter(line => line === "COMPOSER_NATIVE_READY");
      assert(ready.length <= 1, "Ambiguous native readiness receipt");
      if (ready.length === 1) break;
      assert(Date.now() < readinessDeadline, "STALE: native readiness not established before UI actions");
      await sleep(100);
    }
  }
  const databaseDeadline = Date.now() + 20_000;
  while (!existsSync(join(data, "agent.db")) && Date.now() < databaseDeadline) { monitor.healthy(); await sleep(100); }
  assert(existsSync(join(data, "agent.db")), "STALE: test database unavailable");
  assert(statSync(join(data, "agent.db")).nlink === 1, "Shared/hard-linked test database refused");
  assert(slash(dirname(realpathSync.native(join(data, "agent.db")))) === slash(data), "Database redirection refused");
  const turns = () => query<Turn>(data, "select t.id, t.state, t.ended_at, t.model, t.tool_calls_count, t.harness, s.session_type, s.parent_session_id, t.session_id, t.snapshot, s.labels from session_turns t join sessions s on s.id = t.session_id");
  const initial = turns();
  assert(initial.every(turn => turn.ended_at !== null), "Test data has an unfinished turn; use an idle test app");
  const before = new Set(initial.map(turn => turn.id));
  const sessionsBefore = new Set(query<{ id: string }>(data, "select id from sessions").map(row => row.id));
  assert(!owned || (initial.length === 0 && sessionsBefore.size === 0), "Owned flow requires an untouched fresh profile");
  const selectionScope = { ...observedScope, ...(owned ? { OwnedFlow: "1", ...ownership } : {}) };
  const left = `COMPOSER_${randomUUID().replaceAll("-", "")}`, right = "_ANSWER";
  const answer = left + right;
  const prompt = `Do not use tools. Reply only with the concatenation of these two strings, with no spaces or punctuation: first ${left}, second ${right}`;
  assert(!prompt.includes(answer), "Answer must not occur in the user prompt");

  monitor.healthy();
  log("native composer: selecting through the identified test window");
  const selection = await exec(["powershell", "-NoProfile", "-ExecutionPolicy", "Bypass", "-File", join(ROOT, "scripts/browser-live/Drive.ps1"),
    "-AppPid", pidText, "-Action", "SelectComposer", ...Object.entries(selectionScope).flatMap(([key, value]) => [`-${key}`, value])], 120_000);
  monitor.healthy();
  assert(selection.code === 0, `Fresh draft selection refused: ${selection.out.trim()}`);
  const receipts = selection.out.split(/\r?\n/).filter(line => line.startsWith("COMPOSER_DRAFT "));
  assert(receipts.length === 1, "Missing/ambiguous newly observed UI draft identity");
  const draft = JSON.parse(receipts[0]!.slice("COMPOSER_DRAFT ".length)) as { Surface?: string; Editor?: string };
  const runtimeId = /^-?[0-9]+(,-?[0-9]+){1,31}$/;
  assert(typeof draft.Surface === "string" && typeof draft.Editor === "string" && runtimeId.test(draft.Surface) && runtimeId.test(draft.Editor), "Invalid draft surface/editor identity");
  assert(turns().every(turn => before.has(turn.id)), "Selection unexpectedly started a turn");
  const sessionsSelected = query<{ id: string }>(data, "select id from sessions");
  assert(sessionsSelected.length === sessionsBefore.size && sessionsSelected.every(row => sessionsBefore.has(row.id)), "Draft selection changed persisted sessions; refuse before typing");
  // The receipt binds the newly observed unpersisted draft, not an unrelated new
  // database row. Drive proves this same draft before typing and before one Send.
  monitor.healthy();
  await me.drive("Send", { ...observedScope, DraftSurface: draft.Surface, DraftEditor: draft.Editor, Text: prompt });
  const started = Date.now();
  let completed = false;
  while (Date.now() - started < 300_000) {
    monitor.healthy();
    const fresh = turns().filter(turn => !before.has(turn.id));
    assert(fresh.length <= 1, "Ambiguous response: more than one new turn");
    const turn = fresh[0];
    if (turn !== undefined && turn.ended_at !== null) {
      assert(turn.state === SessionTurnState.FinalAnswer, `Turn ended without a final answer: ${turn.state}`);
      assert(turn.model === model && turn.tool_calls_count === 0, "Unexpected model or tool calls");
      assert(!sessionsBefore.has(turn.session_id), "Response belongs to an existing session");
      assert(turn.harness === HARNESS_NAME && turn.session_type === "chat" && turn.parent_session_id === null, "Expected an agha single-agent chat, not Council or a child session");
      const labels = JSON.parse(turn.labels) as Record<string, unknown>;
      const snapshot = JSON.parse(turn.snapshot) as { settings?: { generation?: { text?: { reasoning?: string } } } };
      assert(labels.model === model && labels.reasoning === effort.toLowerCase(), "Persisted model/effort labels differ");
      assert(snapshot.settings?.generation?.text?.reasoning === effort.toLowerCase(), "Persisted effective turn reasoning unavailable or mismatched");
      const messages = query<{ message: string }>(data, "select message from session_messages where turn_id = ? order by sequence", turn.id).map(row => JSON.parse(row.message) as Message);
      const users = messages.filter(message => message.role === "user");
      const assistant = messages.filter(message => message.role === "assistant").at(-1);
      assert(users.length === 1 && textOf(users[0]!) === prompt, "Turn did not contain this run's exact prompt");
      assert(assistant !== undefined && textOf(assistant).trim() === answer, "Completed assistant response did not match expected content");
      await me.drive("ResponseVisible", { ...observedScope, Text: answer, Prompt: prompt });
      monitor.healthy();
      completed = true;
      break;
    }
    log(`native composer: waiting for correlated final answer (${Math.round((Date.now() - started) / 1000)}s)`);
    await sleep(2_000);
  }
  assert(completed, "STALE: no correlated completed assistant response in 300s; scoped cleanup follows");
  monitor.healthy();
  console.log("COMPOSER_FLOW verified");
} catch (error) { failures.push(error); }
finally {
  try {
    await cleanupComposer(owned, {
      async quit() {
        if (monitor) { try { monitor.beginQuit(); } catch (error) { failures.push(error); } }
        try { await me.drive("Quit", { ...scope, ...ownership }); console.log("COMPOSER_FLOW quit"); } catch (error) { failures.push(error); }
        if (monitor) { try { await monitor.finish(); console.log("COMPOSER_FLOW exited"); } catch (error) { failures.push(error); } }
      },
      stopObserver() { monitor?.stop(); },
    });
  } catch (error) { failures.push(error); }
}
if (failures.length) throw new AggregateError(failures, "Native composer flow failed; owned cleanup required");
log(owned ? "PASS native composer: selected, sent once, verified response and clean owned app exit" : "PASS native composer: selected, sent once and verified response; attached app retained");
