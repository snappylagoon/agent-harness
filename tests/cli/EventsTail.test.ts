import { describe, expect, test } from "bun:test";

import { EXIT } from "@agent-harness/cli";
import { AgentError } from "@agent-harness/client-sdk";
import type { Script, StreamScript } from "@agent-harness/client-sdk/testing";

import { SERVER, cli } from "./Support";

// `agha events tail`: what it subscribes to (wire params), the line of an event and of a gap, the one-page read, and the reopen after the last seq.

const envelope = (seq: number, type: string, subject: string | null) => ({ seq, id: `evt_${seq}`, type, source: "host", subject, time: "2026-12-10T10:00:00.000Z", data: {} });

type Opened = { params: Record<string, unknown> }[];

const stream = (opened: Opened, items: { cursor: string; event: unknown }[], then?: () => never): StreamScript =>
  ({
    "events.subscribe": (_: unknown, request: { params: Record<string, unknown> }) => {
      opened.push({ params: request.params });
      return (async function* () {
        yield* items;
        then?.();
      })();
    },
  }) as unknown as StreamScript;

describe("events tail (follow)", () => {
  test.each([
    { name: "no flag: every type", argv: [] as string[], params: { types: ["**"] } },
    { name: "--type repeated and --after", argv: ["--type", "turn.*", "--type", "approval.**", "--after", "12"], params: { types: ["turn.*", "approval.**"], after: "12" } },
  ])("$name", async ({ argv, params }) => {
    const opened: Opened = [];
    const ran = await cli(["events", "tail", ...argv, ...SERVER], { streams: stream(opened, [{ cursor: "13", event: envelope(13, "turn.ended", "ses_1") }]) });
    expect(ran.code).toBe(EXIT.ok);
    expect(opened[0]!.params).toEqual(params);
    expect(ran.out).toContain("13  2026-12-10T10:00:00.000Z  turn.ended  ses_1");
  });

  test("--json prints one {cursor,event} line, and a gap prints a clear line", async () => {
    const opened: Opened = [];
    const streams = stream(opened, [{ cursor: "40", event: { kind: "gap", floor: 31, head: 40 } }]);
    const human = await cli(["events", "tail", ...SERVER], { streams });
    expect(human.out).toContain("gap: events up to 30 were dropped");
    expect(human.out).toContain("continue after 40");
    const json = JSON.parse((await cli(["events", "tail", "--json", ...SERVER], { streams })).out.trim()) as Record<string, unknown>;
    expect(json).toEqual({ cursor: "40", event: { kind: "gap", floor: 31, head: 40 } });
  });

  test("a dropped connection reopens after the last seq; --no-reconnect ends with exit 3", async () => {
    const opened: Opened = [];
    const drop = () => {
      throw new AgentError({ code: "network_error", message: "socket closed" });
    };
    const streams = {
      "events.subscribe": (_: unknown, request: { params: Record<string, unknown> }) => {
        opened.push({ params: request.params });
        const first = opened.length === 1;
        return (async function* () {
          yield { cursor: first ? "5" : "6", event: envelope(first ? 5 : 6, "job.started", null) };
          if (first) {
            drop();
          }
        })();
      },
    } as unknown as StreamScript;
    const ran = await cli(["events", "tail", ...SERVER], { streams });
    expect(ran.code).toBe(EXIT.ok);
    expect(opened.map((entry) => entry.params["after"])).toEqual([undefined, "5"]);
    expect(ran.out).toContain("job.started  -");
    opened.length = 0;
    expect((await cli(["events", "tail", "--no-reconnect", ...SERVER], { streams })).code).toBe(EXIT.network);
  });
});

describe("events tail --once / --limit", () => {
  test.each([
    { name: "--once", argv: ["--once"], params: { types: ["**"], after: 0, limit: 100 } },
    { name: "--limit with --after and --type", argv: ["--limit", "5", "--after", "7", "--type", "job.*"], params: { types: ["job.*"], after: 7, limit: 5 } },
  ])("$name reads one page with the wire params", async ({ argv, params }) => {
    let seen: unknown = null;
    const script: Script = {
      "events.read": (_: unknown, request: { params: unknown }) => {
        seen = request.params;
        return { events: [envelope(8, "job.started", "ses_1")], floor: 1, head: 9 };
      },
    } as unknown as Script;
    const ran = await cli(["events", "tail", ...argv, ...SERVER], { script });
    expect(ran.code).toBe(EXIT.ok);
    expect(seen).toEqual(params);
    expect(ran.out).toContain("job.started");
    expect(ran.out).toContain("head 9");
  });

  test.each([["--limit", "0"], ["--limit", "501"], ["--after", "-1"]])("%s %s is a usage error", async (name, value) => {
    expect((await cli(["events", "tail", name!, value!, ...SERVER])).code).toBe(EXIT.usage);
  });
});
