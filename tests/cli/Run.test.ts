import { describe, expect, test } from "bun:test";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { fail } from "@agent-harness/client-sdk/testing";
import type { Script, StreamScript } from "@agent-harness/client-sdk/testing";

import { SERVER, cli, feed } from "./Support";

// `run` and `chat`: the turn's feed streams to the terminal in order, approvals and questions are asked on it, the exit code says how the turn ended.

const started = { request: {}, turn: { id: "trn_1", state: "pending" }, queued: false, waitingOn: null, created: true };
const SCRIPT: Script = {
  "sessions.create": { session: { id: "ses_1" }, timeline: {}, created: true },
  "turns.start": started,
  "turns.answer": { held: true, requestId: null },
  "turns.get": { turn: { id: "trn_1", state: "final_answer" }, messages: [], toolCalls: [] },
};

const delta = (messageId: string, text: string) => ({ kind: "model.delta", messageId, delta: { kind: "text", text } });
const ended = (state: string) => ({ kind: "turn.ended", state });
const stream = (...events: Record<string, unknown>[]): StreamScript => ({ "turns.follow": events.map((e, i) => feed(i + 1, e)) });
const approval = { kind: "tool.approval_requested", askId: "approve:tu1", call: { name: "shell", toolUseId: "tu1", input: { command: "ls" } } };

// a test is not at a terminal: the default policy would be fail, so the tests that type an answer ask for it
const ASK = ["--on-approval", "ask"] as const;

describe("agha run", () => {
  test("streams the deltas in order, once, with tool calls and the footer on standard error", async () => {
    const events = [
      { kind: "turn.started" },
      delta("m1", "Hel"),
      delta("m1", "lo"),
      { kind: "tool.started", call: { name: "shell", input: { command: "ls" } } },
      { kind: "message.appended", message: { id: "m1", role: "assistant", content: [{ kind: "text", text: "Hello" }] } },
      ended("final_answer"),
    ];
    const { code, out, err, fake } = await cli(["run", "say", "hi", ...SERVER], { script: SCRIPT, streams: stream(...events) });
    expect(code).toBe(0);
    expect(out).toBe("Hello\n");
    expect(err).toContain("tool shell");
    expect(err).toContain("session ses_1  turn trn_1  final_answer");
    expect(fake.calls.map((c) => c.method)).toEqual(["sessions.create", "turns.start"]);
    expect(fake.calls[1]!.params).toMatchObject({ session_id: "ses_1", message: "say hi" });
  });

  test("an answer that came whole (no deltas) is printed from the appended message", async () => {
    const { out } = await cli(["run", "x", ...SERVER], { script: SCRIPT, streams: stream({ kind: "message.appended", message: { id: "m1", role: "assistant", content: [{ kind: "text", text: "whole" }] } }, ended("final_answer")) });
    expect(out).toBe("whole\n");
  });

  test("--json prints each feed line as one JSON line, in order, and nothing else", async () => {
    const { out, err } = await cli(["run", "x", "--json", ...SERVER], { script: SCRIPT, streams: stream({ kind: "turn.started" }, delta("m1", "a"), ended("final_answer")) });
    const lines = out.trim().split("\n").map((line) => JSON.parse(line) as { e: { seq: number; kind: string } });
    expect(lines.map((l) => l.e.seq)).toEqual([1, 2, 3]);
    expect(lines.map((l) => l.e.kind)).toEqual(["turn.started", "model.delta", "turn.ended"]);
    expect(err).not.toContain("{");
  });

  test.each([
    ["final_answer", 0],
    ["failed", 9],
    ["canceled", 9],
    ["exhausted", 9],
    ["timed_out", 9],
  ] as const)("a turn that ends %s exits %i", async (state, expected) => {
    expect((await cli(["run", "x", ...SERVER], { script: SCRIPT, streams: stream(ended(state)) })).code).toBe(expected);
  });

  test("without a turn.ended on the feed the state is read from the turn", async () => {
    const { code, err } = await cli(["run", "x", ...SERVER], { script: { ...SCRIPT, "turns.get": { turn: { id: "trn_1", state: "failed" }, messages: [], toolCalls: [] } }, streams: stream({ kind: "turn.started" }) });
    expect(code).toBe(9);
    expect(err).toContain("failed");
  });

  test("a message queued behind a turn in flight is not followed", async () => {
    const { code, err, fake } = await cli(["run", "x", "--session", "ses_1", ...SERVER], { script: { "turns.start": { request: {}, turn: null, queued: true, waitingOn: { turnId: "t0", state: "running", since: null, queueDepth: 2 }, created: true } } });
    expect(code).toBe(0);
    expect(err).toContain("queued behind the turn in flight (2 waiting)");
    expect(fake.calls.map((c) => c.method)).toEqual(["turns.start"]);
  });

  test("the prompt comes from standard input with -, and without one it is a usage error", async () => {
    const piped = await cli(["run", "-", ...SERVER], { script: SCRIPT, streams: stream(ended("final_answer")), stdin: ["line one", "line two"] });
    expect(piped.fake.calls[1]!.params.message).toBe("line one\nline two");
    expect((await cli(["run", ...SERVER], { script: SCRIPT })).code).toBe(2);
  });
});

describe("approvals in the terminal", () => {
  test.each([
    ["y", { approved: true, duration: "once" }],
    ["yes", { approved: true, duration: "once" }],
    ["t", { approved: true, duration: "turn" }],
    ["s", { approved: true, duration: "session" }],
    ["n", { approved: false, reason: "declined at the terminal" }],
    ["", { approved: false, reason: "declined at the terminal" }],
    ["whatever", { approved: false, reason: "declined at the terminal" }],
  ] as const)("typing %j answers %j", async (typed, expected) => {
    const { fake, err } = await cli(["run", "x", ...ASK, ...SERVER], { script: SCRIPT, streams: stream(approval, ended("final_answer")), stdin: [typed] });
    const answers = fake.calls.filter((c) => c.method === "turns.answer");
    expect(answers).toHaveLength(1);
    expect(answers[0]!.params).toEqual({ session_id: "ses_1", turn_id: "trn_1", ask_id: "approve:tu1", ...expected });
    expect(err).toContain("approval needed: tool shell");
    expect(err).toContain('{"command":"ls"}');
  });

  test("the end of input is a refusal with its reason", async () => {
    const { fake } = await cli(["run", "x", ...ASK, ...SERVER], { script: SCRIPT, streams: stream(approval, ended("final_answer")) });
    expect(fake.calls.find((c) => c.method === "turns.answer")!.params).toMatchObject({ approved: false, reason: "no input to ask" });
  });

  test("--yes approves without asking", async () => {
    const { fake, err } = await cli(["run", "x", "--yes", ...SERVER], { script: SCRIPT, streams: stream(approval, ended("final_answer")) });
    expect(fake.calls.find((c) => c.method === "turns.answer")!.params).toMatchObject({ approved: true, duration: "once" });
    expect(err).not.toContain("allow?");
  });

  test("an ask raised twice on the feed is asked once", async () => {
    const { fake } = await cli(["run", "x", ...ASK, ...SERVER], { script: SCRIPT, streams: stream(approval, approval, ended("final_answer")), stdin: ["y"] });
    expect(fake.calls.filter((c) => c.method === "turns.answer")).toHaveLength(1);
  });

  test.each([
    ["2", { question_id: "colour", chosen: ["blue"] }],
    ["teal", { question_id: "colour", chosen: [], custom: "teal" }],
  ] as const)("a question answered with %j", async (typed, reply) => {
    const ask = { kind: "ask.requested", ask: { id: "q1", kind: "question", questions: [{ id: "colour", title: "Colour?", options: [{ id: "red", label: "Red" }, { id: "blue", label: "Blue" }] }] } };
    const { fake, err } = await cli(["run", "x", ...ASK, ...SERVER], { script: SCRIPT, streams: stream(ask, ended("final_answer")), stdin: [typed] });
    expect(err).toContain("2) Blue");
    expect(fake.calls.find((c) => c.method === "turns.answer")!.params).toMatchObject({ ask_id: "q1", replies: [reply] });
  });
});

describe("agha chat", () => {
  test("one session, a turn per line, /exit leaves", async () => {
    const { code, out, fake } = await cli(["chat", ...SERVER], {
      script: SCRIPT,
      streams: stream(delta("m1", "ok"), ended("final_answer")),
      stdin: ["first", "", "/session", "second", "/exit", "never read"],
    });
    expect(code).toBe(0);
    expect(fake.calls.map((c) => c.method)).toEqual(["sessions.create", "turns.start", "turns.start"]);
    expect(fake.calls.filter((c) => c.method === "turns.start").map((c) => c.params.message)).toEqual(["first", "second"]);
    expect(out).toBe("ok\nok\n");
  });

  test("it continues the session it is given, and the end of input leaves", async () => {
    const { fake } = await cli(["chat", "--session", "ses_9", ...SERVER], { script: SCRIPT, streams: stream(ended("final_answer")), stdin: ["hello"] });
    expect(fake.calls.map((c) => c.method)).toEqual(["turns.start"]);
    expect(fake.calls[0]!.params.session_id).toBe("ses_9");
  });
});

const calls = (fake: { readonly calls: readonly { readonly method: string }[] }, method: string) => fake.calls.filter((c) => c.method === method);

describe("the session and the flags of a run", () => {
  test("--continue takes the latest active session of the caller, then starts the turn on it", async () => {
    const script: Script = { ...SCRIPT, "sessions.list": { items: [{ id: "ses_7" }], nextCursor: null } };
    const { code, fake } = await cli(["run", "x", "--continue", ...SERVER], { script, streams: stream(ended("final_answer")) });
    expect(code).toBe(0);
    expect(fake.calls.map((c) => c.method)).toEqual(["sessions.list", "turns.start"]);
    expect(fake.calls[0]!.params).toMatchObject({ state: "active", limit: 1 });
    expect(fake.calls[1]!.params.session_id).toBe("ses_7");
  });

  test.each([
    ["--continue with no active session", ["--continue"], { "sessions.list": { items: [], nextCursor: null } }],
    ["--continue with --session", ["--continue", "--session", "ses_1"], {}],
    ["--set without =", ["--set", "temperature"], {}],
    ["--metadata without =", ["--metadata", "a"], {}],
    ["--on-approval with an unknown mode", ["--on-approval", "maybe"], {}],
    ["--yes against --on-approval no", ["--yes", "--on-approval", "no"], {}],
    ["--timeout 0", ["--timeout", "0"], {}],
  ] as const)("%s is a usage error and nothing is started", async (_name, flags, script) => {
    const { code, fake } = await cli(["run", "x", ...flags, ...SERVER], { script: script as Script });
    expect(code).toBe(2);
    expect(calls(fake, "turns.start")).toEqual([]);
  });

  test("--output writes the answer to a file as well, and a detached run has none to write", async () => {
    const path = join(mkdtempSync(join(tmpdir(), "agha-")), "answer.md");
    const events = [delta("m1", "Hel"), delta("m1", "lo"), ended("final_answer")];
    const { out } = await cli(["run", "x", "--output", path, ...SERVER], { script: SCRIPT, streams: stream(...events) });
    expect(out).toBe("Hello\n");
    expect(readFileSync(path, "utf8")).toBe("Hello");
    const other = join(mkdtempSync(join(tmpdir(), "agha-")), "none.md");
    await cli(["run", "x", "--detach", "--output", other, ...SERVER], { script: SCRIPT });
    expect(existsSync(other)).toBe(false);
  });

  test("--timeout cancels the turn that is still running, says so and exits 9", async () => {
    const hang: StreamScript = {
      "turns.follow": (_params, request) =>
        (async function* () {
          await new Promise<void>((resolve) => request.signal?.addEventListener("abort", () => resolve(), { once: true }));
        })(),
    };
    const { code, err, fake } = await cli(["run", "x", "--timeout", "0.05", ...SERVER], { script: SCRIPT, streams: hang });
    expect(code).toBe(9);
    expect(err).toContain("timed out after 0.05s");
    expect(calls(fake, "turns.cancel")).toHaveLength(1);
  });
});

describe("--on-approval", () => {
  const answersOf = (fake: { readonly calls: readonly { readonly method: string; readonly params: Record<string, unknown> }[] }) => fake.calls.filter((c) => c.method === "turns.answer").map((c) => c.params);
  const refused = { approved: false, reason: "no one to ask (--on-approval fail)" };

  // [what is given, at a terminal, the answer the server gets, exit code, how often the turn was canceled]
  test.each([
    ["--on-approval yes", ["--on-approval", "yes"], false, { approved: true, duration: "once" }, 0, 0],
    ["--on-approval no", ["--on-approval", "no"], false, { approved: false, reason: "denied by --on-approval no" }, 0, 0],
    ["--on-approval fail", ["--on-approval", "fail"], true, refused, 10, 1],
    ["nothing, without a terminal", [], false, refused, 10, 1],
    ["--no-input, at a terminal", ["--no-input"], true, refused, 10, 1],
    ["nothing, at a terminal (asks, and y was typed)", [], true, { approved: true, duration: "once" }, 0, 0],
  ] as const)("%s", async (_name, flags, interactive, answer, exit, canceled) => {
    const { code, fake } = await cli(["run", "x", ...flags, ...SERVER], { script: SCRIPT, streams: stream(approval, ended("final_answer")), stdin: ["y"], interactive });
    expect(code).toBe(exit);
    expect(answersOf(fake)).toEqual([{ session_id: "ses_1", turn_id: "trn_1", ask_id: "approve:tu1", ...answer }]);
    expect(calls(fake, "turns.cancel")).toHaveLength(canceled);
  });

  test("wait leaves the ask to someone else, says which one, and follows on to the end", async () => {
    const { code, err, fake } = await cli(["run", "x", "--on-approval", "wait", ...SERVER], { script: SCRIPT, streams: stream(approval, ended("final_answer")) });
    expect(code).toBe(0);
    expect(err).toContain("waiting for someone to answer approve:tu1");
    expect(answersOf(fake)).toEqual([]);
  });

  test.each([
    ["fail", 10, 1],
    ["no", 10, 1],
    ["wait", 0, 0],
  ] as const)("a question under %s is not answered by the CLI (exit %i)", async (mode, exit, canceled) => {
    const ask = { kind: "ask.requested", ask: { id: "q1", kind: "question", questions: [{ id: "colour", title: "Colour?" }] } };
    const { code, fake } = await cli(["run", "x", "--on-approval", mode, ...SERVER], { script: SCRIPT, streams: stream(ask, ended("final_answer")) });
    expect(code).toBe(exit);
    expect(answersOf(fake)).toEqual([]);
    expect(calls(fake, "turns.cancel")).toHaveLength(canceled);
  });
});

describe("chat: a slash line and Ctrl+C", () => {
  const action = { kind: "action", command: "model", ok: true, message: "model is now gpt", effects: ["model"] };

  test("a /command line goes to commands.run with its arguments, and the loop goes on; /exit still leaves", async () => {
    const { code, out, fake } = await cli(["chat", ...SERVER], { script: { ...SCRIPT, "commands.run": action }, streams: stream(delta("m1", "ok"), ended("final_answer")), stdin: ["/model gpt", "hello", "/exit", "never read"] });
    expect(code).toBe(0);
    expect(fake.calls.map((c) => c.method)).toEqual(["sessions.create", "commands.run", "turns.start"]);
    expect(fake.calls[1]!.params).toEqual({ session_id: "ses_1", command: "/model", arguments: "gpt" });
    expect(out).toBe("model is now gpt\nok\n");
  });

  test("a command without arguments sends none, and a client-only command says the app does it", async () => {
    const client = { kind: "client", command: "theme", clientAction: "theme.toggle", arguments: {} };
    const { err, fake } = await cli(["chat", "--session", "ses_1", ...SERVER], { script: { "commands.run": client }, stdin: ["/theme"] });
    expect(fake.calls[0]!.params).toEqual({ session_id: "ses_1", command: "/theme" });
    expect(err).toContain("done by the app: theme has no effect in the CLI");
  });

  test("a prompt command is followed as the turn it started", async () => {
    const prompt = { kind: "prompt", command: "review", text: "review src", request: {}, turn: { id: "trn_1", state: "pending" }, queued: false, waitingOn: null, created: true };
    const { out, fake } = await cli(["chat", "--session", "ses_1", ...SERVER], { script: { ...SCRIPT, "commands.run": prompt }, streams: stream(delta("m1", "looks fine"), ended("final_answer")), stdin: ["/review src"] });
    expect(out).toBe("looks fine\n");
    expect(calls(fake, "turns.start")).toEqual([]);
  });

  test("an unknown command prints the error and keeps the loop going", async () => {
    const { code, err, fake } = await cli(["chat", "--session", "ses_1", ...SERVER], { script: { ...SCRIPT, "commands.run": fail("command_not_found", "no command named nope") }, streams: stream(ended("final_answer")), stdin: ["/nope", "hello"] });
    expect(code).toBe(0);
    expect(err).toContain("error: no command named nope (command_not_found)");
    expect(calls(fake, "turns.start")).toHaveLength(1);
  });

  test("Ctrl+C during a turn cancels that turn only: the loop goes on with a fresh signal", async () => {
    let current = new AbortController();
    let rearmed = 0;
    const interrupt = {
      get signal() {
        return current.signal;
      },
      rearm() {
        rearmed += 1;
        current = new AbortController();
      },
    };
    let follows = 0;
    const streams: StreamScript = {
      "turns.follow": (_params, request) =>
        (async function* () {
          follows += 1;
          if (follows === 1) {
            current.abort();
            if (request.signal?.aborted !== true) {
              await new Promise<void>((resolve) => request.signal?.addEventListener("abort", () => resolve(), { once: true }));
            }
            return;
          }
          yield feed(1, delta("m1", "ok"));
          yield feed(2, ended("final_answer"));
        })(),
    };
    const { code, out, err, fake } = await cli(["chat", ...SERVER], { script: SCRIPT, streams, stdin: ["first", "second", "/exit"], interrupt });
    expect(code).toBe(0);
    expect(fake.calls.map((c) => c.method)).toEqual(["sessions.create", "turns.start", "turns.cancel", "turns.start"]);
    expect(err).toContain("canceled");
    expect(out).toBe("ok\n");
    expect(rearmed).toBe(1);
  });
});
