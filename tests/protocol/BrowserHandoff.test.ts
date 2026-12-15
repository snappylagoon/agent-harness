import { expect, test } from "bun:test";
import { BrowserActionWireSchema, BrowserEngineKind, BrowserProfileMode } from "@agent-harness/protocol/BrowserAutomation";
import { BrowserHandoffEventWireSchema, browserHandoffEventData } from "@agent-harness/protocol/BrowserHandoff";
import { EventType } from "@agent-harness/event-bus";

const open = { kind: "open", url: "https://example.com/" } as const;

test("an open action without engine or profile parses and stays without them (cdp and fresh are the defaults)", () => {
  expect(BrowserActionWireSchema.parse(open)).toEqual(open);
});
test.each([
  ["engine", BrowserEngineKind.Cdp], ["engine", BrowserEngineKind.InPage], ["profile", BrowserProfileMode.Fresh], ["profile", BrowserProfileMode.Site],
])("open accepts %s %s", (field, value) => {
  expect(BrowserActionWireSchema.parse({ ...open, [field]: value })).toEqual({ ...open, [field]: value });
});
test.each([["engine", "cef"], ["engine", "engine_cdp"], ["profile", "persistent"], ["profile", "../site"]])("open refuses %s %s", (field, value) => {
  expect(BrowserActionWireSchema.safeParse({ ...open, [field]: value }).success).toBe(false);
});
test("only open takes engine and profile", () => {
  expect(BrowserActionWireSchema.safeParse({ kind: "snapshot", expected_page_epoch: 1, max_nodes: 1, max_text_chars: 1, engine: "cdp" }).success).toBe(false);
});
test("the handoff event data is snake_case ids and small state", () => {
  expect(browserHandoffEventData({ sessionId: "s", pageId: "p", origin: "https://a.example", epoch: 2 })).toEqual({ session_id: "s", page_id: "p", origin: "https://a.example", epoch: 2 });
  expect(BrowserHandoffEventWireSchema.safeParse({ session_id: "s", page_id: "p", origin: "o", epoch: 0 }).success).toBe(false);
});
test("the handoff event types are dotted browser types", () => {
  expect([EventType.BrowserLoginWallDetected, EventType.BrowserPersonResumed]).toEqual(["browser.login_wall_detected", "browser.person_resumed"]);
});
