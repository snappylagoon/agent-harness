import { afterEach, describe, expect, test } from "bun:test";
import { ClientEventKind } from "@agent-harness/protocol";
import { clientReporter, type ClientReportEvent } from "../../apps/agent-harness-app/src/lib/ClientReport";
import { native } from "../../apps/agent-harness-app/src/native/Native";
import { NoticeActions } from "../../apps/agent-harness-app/src/native/NoticeActions";
import { NoticeResult } from "../../apps/agent-harness-app/src/native/NoticeResult";

test("only an explicit desktop tap opens the matching session once", () => {
  const actions = new NoticeActions();
  const opened: string[] = [];
  actions.register(() => opened.push("first"));
  const id = actions.register(() => opened.push("second"));
  actions.handle({ actionId: "tap", notification: null });
  actions.handle({ actionId: "dismiss", notification: { id } });
  actions.handle({ actionId: "tap", notification: { id: 0 } });
  expect(opened).toEqual([]);
  actions.handle({ actionId: "tap", notification: { id } });
  actions.handle({ actionId: "tap", notification: { id } });
  expect(opened).toEqual(["second"]);
});

class Granted {
  static permission = "granted";
  onclick: (() => void) | null = null;
  constructor(readonly title: string) {}
}

const scope = globalThis as { Notification?: unknown };
const original = scope.Notification;

afterEach(() => {
  scope.Notification = original;
});

describe("the result of an OS notice in the browser", () => {
  test.each([
    { name: "no Notification API", api: undefined, expected: NoticeResult.Unsupported },
    { name: "permission denied", api: { permission: "denied" }, expected: NoticeResult.PermissionDenied },
    { name: "permission granted", api: Granted, expected: NoticeResult.Shown },
    { name: "the API throws", api: class { static permission = "granted"; constructor() { throw new Error("blocked"); } }, expected: NoticeResult.Failed },
  ])("$name is reported as $expected", async ({ api, expected }) => {
    scope.Notification = api;
    const sent: ClientReportEvent[] = [];
    clientReporter.attach((events) => void sent.push(...events));
    await native.notify("Turn finished", "");
    clientReporter.flush();
    expect(sent).toEqual([expect.objectContaining({ kind: ClientEventKind.Notice, name: expected })]);
  });
});
