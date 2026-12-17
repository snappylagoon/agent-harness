import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { negotiate, protocolRange, versionsMeet } from "@agent-harness/protocol/wire/Version";
import { FEED_KINDS, FeedLine } from "@agent-harness/protocol/ws/Feed";
import { CLOSED_REASONS, FeedNotification, ServerControl, WsFrame, frameKind } from "@agent-harness/protocol/ws/Messages";

import { ROOT } from "../guards/SourceScan";

// The JSON of section 2.2.2 of the catalogue, read from the document: every frame it shows is a frame of the schema.

const section = (): string => {
  const text = readFileSync(join(ROOT, "docs/specs/PROTOCOL_CATALOGUE.md"), "utf8").replaceAll("\r\n", "\n");
  const start = text.indexOf("#### 2.2.2");
  return text.slice(start, text.indexOf("#### 2.2.3"));
};

/** The top-level JSON objects of a text, in order (a line may hold two). */
function jsonObjects(text: string): unknown[] {
  const found: unknown[] = [];
  let depth = 0;
  let start = -1;
  let inString = false;
  for (let index = 0; index < text.length; index += 1) {
    const char = text[index]!;
    if (inString) {
      inString = !(char === '"' && text[index - 1] !== "\\");
    } else if (char === '"') {
      inString = true;
    } else if (char === "{") {
      start = depth === 0 ? index : start;
      depth += 1;
    } else if (char === "}") {
      depth -= 1;
      if (depth === 0) {
        found.push(JSON.parse(text.slice(start, index + 1)));
      }
    }
  }
  return found;
}

const examples = [...section().matchAll(/```json\n([\s\S]*?)```/g)].flatMap((block) => jsonObjects(block[1]!));

describe("the frames of the catalogue", () => {
  test("the document shows them: hello, ok, error, request, responses, subscribe, notifications and the control lines", () => {
    expect(examples.length).toBeGreaterThanOrEqual(16);
  });

  test.each(examples.map((frame, index) => [index, JSON.stringify(frame).slice(0, 70), frame] as const))("#%d %s parses as a frame", (_index, _label, frame) => {
    expect(WsFrame.safeParse(frame).success).toBe(true);
    expect(frameKind(frame)).not.toBeNull();
  });

  test("the four kinds are told apart by their members", () => {
    const kinds = examples.map((frame) => frameKind(frame));
    expect(new Set(kinds)).toEqual(new Set(["control", "request", "response", "notification"]));
  });

  test("the notifications of a turn feed carry a feed line", () => {
    const notifications = examples.filter((frame) => frameKind(frame) === "notification");
    expect(notifications.length).toBe(2);
    for (const frame of notifications) {
      expect(FeedNotification.safeParse(frame).success).toBe(true);
    }
  });
});

describe("what is not a frame", () => {
  const bad: readonly (readonly [label: string, value: unknown])[] = [
    ["an unknown control", { ctl: "resume", sub: "s" }],
    ["a request without params", { id: 1, method: "turns.cancel" }],
    ["a response with both members", { id: 1, result: {}, error: { code: "x", message: "m", details: null } }],
    ["an array", []],
    ["a string", "ping"],
  ];
  test.each(bad)("%s", (_label, value) => {
    expect(WsFrame.safeParse(value).success).toBe(false);
  });
});

describe("the feed line", () => {
  const minimal = (cls: string, kind: string): unknown => {
    const common = { kind, seq: 1 };
    const extra: Record<string, unknown> =
      cls === "session" ? { sessionId: "s" }
      : kind === "feed.gap" ? { after: 1, through: 2 }
      : kind === "feed.end" ? { state: "final_answer" }
      : kind === "trace.dropped" ? { count: 3 }
      : kind.startsWith("hook.") ? { hookId: "h", hookEvent: "pre_tool_use", hookKind: "gate", decision: null, error: "e", elapsedMs: 4 }
      : {};
    return { v: 1, c: cls, e: { ...common, ...extra } };
  };
  const all = Object.entries(FEED_KINDS).flatMap(([cls, kinds]) => kinds.map((kind) => [cls, kind] as const));

  test("45 loop events, 3 hook events, 14 session events and 3 markers", () => {
    expect(all).toHaveLength(45 + 3 + 14 + 3);
  });

  test.each(all)("%s line, kind %s", (cls, kind) => {
    expect(FeedLine.safeParse(minimal(cls, kind)).success).toBe(true);
  });

  test("a kind in the wrong class is refused, and v is 1", () => {
    expect(FeedLine.safeParse(minimal("observe", "turn.started")).success).toBe(false);
    expect(FeedLine.safeParse({ ...(minimal("commit", "turn.started") as object), v: 2 }).success).toBe(false);
  });
});

describe("versions", () => {
  const cases: readonly (readonly [client: { min: number; max: number }, meets: boolean, settles: number | null])[] = [
    [{ min: 1, max: 1 }, true, 1],
    [{ min: 0, max: 3 }, true, 1],
    [{ min: 2, max: 3 }, false, null],
  ];
  test.each(cases)("client %j", (client, meets, settles) => {
    expect(versionsMeet(client)).toBe(meets);
    expect(negotiate(client)).toBe(settles);
  });
  test("the supported range is 1 to 1", () => {
    expect(protocolRange).toEqual({ min: 1, max: 1 });
  });
});

// Every closed reason is one the server sends (Ws.ts: the stream ended, the client lagged, the token lapsed, the stream failed);
// a subscription the client ends gets the `unsubscribed` control, not a `closed`.
describe("control reasons", () => {
  test("the closed reasons are the four the server sends", () => {
    expect([...CLOSED_REASONS]).toEqual(["ended", "lagged", "access_lost", "error"]);
  });

  test.each([
    ["a goodbye for a shutdown", { ctl: "goodbye", reason: "shutting_down" }, true],
    ["a goodbye with a free-text reason", { ctl: "goodbye", reason: "because" }, false],
    ["a closed with the old reason", { ctl: "closed", sub: "s", reason: "unsubscribed" }, false],
  ])("%s", (_name, frame, ok) => {
    expect(ServerControl.safeParse(frame).success).toBe(ok);
  });
});
