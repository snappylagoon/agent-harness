import { describe, expect, test } from "bun:test";

import { COMMANDS, EXIT, parseArgs } from "@agent-harness/cli";
import type { Context } from "@agent-harness/cli";
import { AgentError } from "@agent-harness/client-sdk";
import type { Script, StreamScript } from "@agent-harness/client-sdk/testing";

import { SERVER, cli, feed } from "./Support";

// The watch and wait commands over the fake client: what they subscribe to (wire params), what a person and a script read, and how they end.

const TIMEOUT = 124;
const never = async function* (): AsyncGenerator<{ cursor: string; event: unknown }> {
  await new Promise(() => undefined);
};
const down = () => new AgentError({ code: "network_error", message: "socket closed" });

type Seen = { params: Record<string, unknown> | null };

/** A stream that records the params it was opened with and sends one event. */
const once = (seen: Seen, event: Record<string, unknown>) => (_: unknown, request: { params: Record<string, unknown> }) => {
  seen.params = request.params;
  return (async function* () {
    yield { cursor: "7", event };
  })();
};

const WATCHES: readonly { name: string; argv: string[]; method: string; params: Record<string, unknown>; event: Record<string, unknown>; human: string[] }[] = [
  { name: "approvals watch", argv: ["approvals", "watch", "ses_1"], method: "approvals.watch", params: { session_id: "ses_1" }, event: { change: "raised", turn: { session_id: "ses_1", turn_id: "trn_1", kind: "approval", ask_id: "a1", tool: "shell", input: {}, title: "Run ls", deadline: null } }, human: ["raised", "a1", "shell", "Run ls"] },
  { name: "sessions watch --after", argv: ["sessions", "watch", "ses_1", "--after", "c0"], method: "sessions.watch", params: { session_id: "ses_1", after: "c0" }, event: { change: "updated", session: { id: "ses_1", state: "active", title: "Plan" } }, human: ["updated", "ses_1", "Plan"] },
  { name: "jobs watch", argv: ["jobs", "watch", "ses_1"], method: "jobs.watch", params: { session_id: "ses_1" }, event: { change: "started", job: { id: "job_1", tool: "shell", state: "running" } }, human: ["started", "job_1", "shell"] },
  { name: "memory watch --session", argv: ["memory", "watch", "--session", "ses_1"], method: "memory.watch", params: { session_id: "ses_1" }, event: { id: "m1", session_id: "ses_1", action: "added", memory_ids: ["mem_1"], at: "x" }, human: ["added", "ses_1", "mem_1"] },
  { name: "host events", argv: ["host", "events"], method: "host.events", params: {}, event: { kind: "failed", loop: "sweep", error: { message: "boom" } }, human: ["failed", "sweep", "boom"] },
];

describe("watch commands", () => {
  test.each(WATCHES)("$name subscribes with the wire params and prints a line, or the {cursor,event} JSON", async (w) => {
    const seen: Seen = { params: null };
    const streams = { [w.method]: once(seen, w.event) } as unknown as StreamScript;
    const human = await cli([...w.argv, ...SERVER], { streams });
    expect(human.code).toBe(0);
    expect(seen.params).toEqual(w.params);
    for (const text of w.human) {
      expect(human.out).toContain(text);
    }
    const json = await cli([...w.argv, ...SERVER, "--json"], { streams });
    const line = JSON.parse(json.out.trim()) as Record<string, unknown>;
    expect(line.cursor).toBe("7");
    expect(Object.keys(line)).toEqual(["cursor", "event"]);
  });
});

describe("a dropped connection", () => {
  const drops = (opens: { after: unknown }[]): StreamScript =>
    ({
      "sessions.watch": (_: unknown, request: { params: Record<string, unknown> }) => {
        opens.push({ after: request.params.after });
        const first = opens.length === 1;
        return (async function* () {
          yield { cursor: first ? "5" : "6", event: { change: "updated", session: { id: "ses_1", state: "active", title: "t" } } };
          if (first) {
            throw down();
          }
        })();
      },
    }) as unknown as StreamScript;

  test("--no-reconnect ends with exit 3", async () => {
    const opens: { after: unknown }[] = [];
    const ran = await cli(["sessions", "watch", "--no-reconnect", ...SERVER], { streams: drops(opens) });
    expect(ran.code).toBe(EXIT.network);
    expect(opens).toHaveLength(1);
  });

  test("by default it reopens sessions.watch after the last cursor", async () => {
    const opens: { after: unknown }[] = [];
    const ran = await cli(["sessions", "watch", ...SERVER], { streams: drops(opens) });
    expect(ran.code).toBe(0);
    expect(opens).toEqual([{ after: undefined }, { after: "5" }]);
    expect(ran.err).toContain("reconnecting");
  });
});

const item = (sessionId: string, askId: string) => ({ sessionId, turnId: "trn_1", turnState: "awaiting_approval", kind: "approval", askId, tool: "shell", input: {}, title: "Run ls", description: "" });
const waiting = (...items: ReturnType<typeof item>[]): Script => ({ "approvals.waiting": { items, nextCursor: null } });

describe("approvals wait", () => {
  test.each([
    { name: "one ask is there: exit 0 and the ask", argv: [] as string[], items: [item("ses_1", "a1")], code: 0, out: "a1" },
    { name: "nothing comes in time: the timeout code", argv: [], items: [], code: TIMEOUT, out: "no asks waiting" },
    { name: "--count 2 with one ask: the timeout code, the ask is still printed", argv: ["--count", "2"], items: [item("ses_1", "a1")], code: TIMEOUT, out: "a1" },
    { name: "--count 2 with two asks: exit 0", argv: ["--count", "2"], items: [item("ses_1", "a1"), item("ses_1", "a2")], code: 0, out: "a2" },
    { name: "an ask of another session does not count", argv: ["ses_1"], items: [item("ses_2", "a9")], code: TIMEOUT, out: "no asks waiting" },
  ])("$name", async ({ argv, items, code, out }) => {
    const ran = await cli(["approvals", "wait", ...argv, "--timeout", "0.05", "--interval", "0.01", ...SERVER], { script: waiting(...items) });
    expect(ran.code).toBe(code);
    expect(ran.out).toContain(out);
  });

  test("it polls until an ask appears", async () => {
    let polls = 0;
    const script: Script = { "approvals.waiting": () => ({ items: ++polls < 3 ? [] : [item("ses_1", "a1")], nextCursor: null }) };
    const ran = await cli(["approvals", "wait", "--interval", "0.01", ...SERVER], { script });
    expect(ran.code).toBe(0);
    expect(polls).toBe(3);
  });

  test.each([["--count", "0"], ["--interval", "0"], ["--timeout", "-1"]])("%s %s is a usage error", async (name, value) => {
    expect((await cli(["approvals", "wait", name!, value!, ...SERVER], { script: waiting() })).code).toBe(EXIT.usage);
  });
});

describe("jobs wait", () => {
  const job = { id: "job_1", tool: "shell", state: "running" };
  const events = [
    { cursor: "1", event: { change: "started", job } },
    { cursor: "2", event: { change: "settled", job: { ...job, state: "succeeded" } } },
  ];
  const running = (...items: (typeof job)[]): Script => ({ "jobs.list": { items, nextCursor: null } });

  test("none running: exit 0 at once, without subscribing", async () => {
    const ran = await cli(["jobs", "wait", "ses_1", ...SERVER], { script: running() });
    expect(ran.code).toBe(0);
    expect(ran.out).toContain("no running jobs");
    expect(ran.fake.calls[0]!.params).toEqual({ session_id: "ses_1", states: ["running"] });
  });

  test("ends with 0 when the running job settles", async () => {
    const ran = await cli(["jobs", "wait", "ses_1", ...SERVER], { script: running(job), streams: { "jobs.watch": events } });
    expect(ran.code).toBe(0);
    expect(ran.out).toContain("settled");
  });

  test("a job that does not settle in time gives the timeout code", async () => {
    const streams = { "jobs.watch": () => never() } as unknown as StreamScript;
    const ran = await cli(["jobs", "wait", "ses_1", "--timeout", "0.05", ...SERVER], { script: running(job), streams });
    expect(ran.code).toBe(TIMEOUT);
  });
});

describe("sessions tail", () => {
  const turns: Script = { "turns.list": { timeline: {}, items: [{ id: "trn_1", depth: 1, state: "final_answer" }], nextCursor: null } };
  const streams: StreamScript = {
    "sessions.watch": [],
    "turns.follow": [feed(1, { kind: "message.appended", message: { id: "m1", role: "assistant", content: [{ kind: "text", text: "hello" }] } }), feed(2, { kind: "turn.ended", state: "final_answer" })],
  };

  test("--from-start follows the finished turns: readable lines, or the feed lines with --json", async () => {
    const human = await cli(["sessions", "tail", "ses_1", "--from-start", ...SERVER], { script: turns, streams });
    expect(human.code).toBe(0);
    expect(human.out).toBe("assistant: hello\nturn ended: final_answer\n");
    const json = await cli(["sessions", "tail", "ses_1", "--from-start", "--json", ...SERVER], { script: turns, streams });
    expect(json.out.trim().split("\n").map((l) => (JSON.parse(l) as { event: { e: { seq: number } } }).event.e.seq)).toEqual([1, 2]);
  });

  test("without --from-start a finished turn is not replayed", async () => {
    const ran = await cli(["sessions", "tail", "ses_1", ...SERVER], { script: turns, streams });
    expect(ran.out).toBe("");
  });
});

describe("Ctrl+C", () => {
  test.each([
    { name: ["approvals", "wait"], client: { approvals: { waiting: async () => ({ items: [], nextCursor: null }) } } },
    { name: ["approvals", "watch"], client: { approvals: { watch: () => Object.assign(never(), { cursor: null, close: async () => undefined }) } } },
  ])("$name ends with 130", async ({ name, client }) => {
    const controller = new AbortController();
    setTimeout(() => controller.abort(), 20);
    const command = COMMANDS.find((c) => c.path.join(" ") === name.join(" "))!;
    const ctx = { client, io: { stdout: () => undefined, signal: controller.signal }, args: [], flags: parseArgs([], command.flags).flags, json: false, note: () => undefined } as unknown as Context;
    expect(await command.run(ctx)).toBe(EXIT.interrupted);
  });
});
