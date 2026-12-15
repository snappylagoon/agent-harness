import { expect, test } from "bun:test";
import { detectLoginWall, nextBrowserPage, observedBrowserPage, type BrowserPageEvent, type BrowserPageState } from "@agent-harness/sessions";

const observation = (snapshot = false) => ({ page: { pageEpoch: 3, documentId: "d" }, snapshot: snapshot ? ({ kind: "snapshot", snapshotId: "s", nodes: [], truncated: false } as never) : null });
const ready: BrowserPageState = { phase: "ready", observation: observation(true) };
const busy: BrowserPageState = { phase: "busy", actionId: "a", prior: observation(true) };
const busyFirst: BrowserPageState = { phase: "busy", actionId: "a", prior: null };
const uncertain: BrowserPageState = { phase: "uncertain", page: null };
const waiting: BrowserPageState = { phase: "awaiting_person", reason: "login_wall", prior: observation(true), origin: "https://a.example" };
const waitingFirst: BrowserPageState = { phase: "awaiting_person", reason: "login_wall", prior: null, origin: "https://a.example" };
const closed: BrowserPageState = { phase: "closed", reason: "closed" };
const wall: BrowserPageEvent = { kind: "login_wall_detected", origin: "https://a.example" };

test.each<[string, BrowserPageState, BrowserPageEvent, BrowserPageState]>([
  ["ready + wall -> awaiting_person keeps the observation", ready, wall, waiting],
  ["busy + wall -> awaiting_person keeps the prior", busy, wall, waiting],
  ["busy without prior + wall -> awaiting_person without prior", busyFirst, wall, waitingFirst],
  ["wall for an older epoch is stale", ready, { ...wall, pageEpoch: 2 }, ready],
  ["wall for the current epoch applies", ready, { ...wall, pageEpoch: 3 }, waiting],
  ["duplicate wall is inert", waiting, wall, waiting],
  ["wall on uncertain is inert", uncertain, wall, uncertain],
  ["resume drops the snapshot", waiting, { kind: "person_resumed" }, { phase: "ready", observation: observation(false) }],
  ["resume without a prior observation is uncertain", waitingFirst, { kind: "person_resumed" }, uncertain],
  ["resume on ready is a late duplicate", ready, { kind: "person_resumed" }, ready],
  ["resume on busy is inert", busy, { kind: "person_resumed" }, busy],
  ["cancel while waiting closes", waiting, { kind: "cancel" }, { phase: "closed", reason: "cancelled" }],
  ["cancel on ready is inert", ready, { kind: "cancel" }, ready],
  ["closed event closes any live page", waiting, { kind: "closed", reason: "revoked" }, { phase: "closed", reason: "revoked" }],
  ["closed absorbs a wall", closed, wall, closed],
  ["closed absorbs a resume", closed, { kind: "person_resumed" }, closed],
  ["closed absorbs another close reason", closed, { kind: "closed", reason: "x" }, closed],
])("nextBrowserPage: %s", (_name, state, event, expected) => {
  expect(nextBrowserPage(state, event)).toEqual(expected);
});

test.each<[string, BrowserPageState, number | null]>([
  ["ready", ready, 3], ["busy", busy, 3], ["waiting", waiting, 3], ["waiting without prior", waitingFirst, null], ["uncertain", uncertain, null], ["closed", closed, null],
])("observedBrowserPage: %s", (_name, state, epoch) => {
  expect(observedBrowserPage(state)?.pageEpoch ?? null).toBe(epoch);
});

const node = (role: string, name: string) => ({ role, name });
test.each<[string, { role: string; name: string }[], string[], boolean]>([
  ["password field and Sign in button", [node("textbox", "Email"), node("textbox", "Password"), node("button", "Sign in")], [], true],
  ["password role and Log in link", [node("password", ""), node("link", "Log in")], [], true],
  ["login spelled as one word", [node("textbox", "Senha"), node("button", "Login")], [], true],
  ["password field without a sign-in control", [node("textbox", "Password"), node("button", "Continue")], [], false],
  ["a sign-in link alone is not a wall", [node("link", "Sign in"), node("heading", "News")], [], false],
  ["a text node mentioning passwords is not a field", [node("text", "Forgot password"), node("button", "Sign in")], [], false],
  ["configured hint names the control", [node("textbox", "Password"), node("button", "Entrar")], ["entrar"], true],
  ["no nodes", [], [], false],
])("detectLoginWall: %s", (_name, nodes, hints, expected) => {
  expect(detectLoginWall(nodes, hints)).toBe(expected);
});
