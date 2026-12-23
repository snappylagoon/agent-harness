import { afterEach, describe, expect, test } from "bun:test";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { AiCallerSchema } from "@agent-harness/core/Caller";
import { AiRole } from "@agent-harness/core/Messages";
import { createHost } from "@agent-harness/host";
import type { IHost } from "@agent-harness/host";
import { SessionFeedbackTrust } from "@agent-harness/sessions";
import { SessionConfigSchema } from "@agent-harness/sessions/records/Settings";
import { updateSessionTypeSettings } from "@agent-harness/sessions/services/SessionTypeSettings";

const ann = AiCallerSchema.parse({ id: "ann" });
const bob = AiCallerSchema.parse({ id: "bob" });
const robot = AiCallerSchema.parse({ id: "robot", kind: "service" });
const dirs: string[] = [];
const hosts: IHost[] = [];

async function open(): Promise<IHost> {
  const dir = mkdtempSync(join(tmpdir(), "host-sessions-"));
  dirs.push(dir);
  const host = await createHost({
    plugins: [
      { id: "storage", module: "@agent-harness/plugin-storage/Storage", options: { url: `libsql:${dir.replaceAll("\\", "/")}/host.db` } },
      { id: "fake", module: "@agent-harness/plugin-providers/Fake", options: { replies: ["hello", "again", "again", "again"] } },
      { id: "own", module: "@agent-harness/plugin-harnesses/AgentHarness" },
      { id: "router", module: "@agent-harness/plugin-harnesses/Router" },
    ] as never,
    agent: { model: "fake:scripted" },
  });
  hosts.push(host);
  await host.withEnv((env) => updateSessionTypeSettings(env, { caller: ann, code: "chat", config: SessionConfigSchema.parse({ feedback: { collect: true } }) }));
  return host;
}

afterEach(async () => {
  await Promise.all(hosts.splice(0).map((host) => host.dispose()));
  for (const dir of dirs.splice(0)) {
    try {
      rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
    } catch {
    }
  }
});

async function answered(host: IHost) {
  const { session } = await host.createSession({ caller: ann });
  const { turn } = await host.generate({ caller: ann, sessionId: session.id, message: "hi" });
  const transcript = await host.getTranscript({ caller: ann, sessionId: session.id });
  const messages = transcript.items[0]?.messages ?? [];
  const answer = messages.filter((item) => item.message.role === AiRole.ASSISTANT).at(-1);
  return { session, turn, messageId: answer?.id ?? "" };
}

async function code(work: Promise<unknown>): Promise<unknown> {
  return await work.then(
    () => "no error",
    (error: { code?: unknown }) => error.code,
  );
}

async function ended(host: IHost, sessionId: string, turnId: string): Promise<string> {
  await new Promise((resolve) => setTimeout(resolve, 1500));
  for (let waited = 0; waited < 20_000; waited += 1000) {
    const turn = (await host.getTranscript({ caller: ann, sessionId })).items.find((item) => item.turn.id === turnId);
    if (turn !== undefined && ["final_answer", "failed", "exhausted"].includes(turn.turn.state)) {
      return turn.turn.state;
    }
    await new Promise((resolve) => setTimeout(resolve, 1000));
  }
  throw new Error(`STALE: turn ${turnId} did not end in 20 s`);
}

describe("host session methods", () => {
  test("get, list and update: the owner sees and changes them, another caller finds nothing", async () => {
    const host = await open();
    const { session, turn } = await answered(host);
    const got = await host.getSession({ caller: ann, sessionId: session.id });
    expect([got.head?.id, got.turnCount]).toEqual([turn.id, 1]);
    expect((await host.listSessions({ caller: ann })).items.map((item) => item.id)).toEqual([session.id]);
    expect((await host.listSessions({ caller: bob })).items).toEqual([]);
    expect((await host.updateSession({ caller: ann, sessionId: session.id, title: "Plan" })).session.title).toBe("Plan");
    expect(await code(host.getSession({ caller: bob, sessionId: session.id }))).toBe("session_not_found");
    expect(await code(host.updateSession({ caller: bob, sessionId: session.id, title: "x" }))).toBe("session_not_found");
  });

  test("viewing a session marks its notices seen", async () => {
    const host = await open();
    await host.listNotifications({ caller: ann });
    const { session } = await answered(host);
    const unseen = async () => (await host.listNotifications({ caller: ann })).items.filter((item) => item.sessionId === session.id).length;
    for (let waited = 0; waited < 3000 && (await unseen()) === 0; waited += 100) {
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
    expect(await unseen()).toBe(1);
    await host.markSessionSeen({ caller: ann, sessionId: session.id });
    expect(await unseen()).toBe(0);
  });

  test("timelines, transcript, summaries and children read through the view check", async () => {
    const host = await open();
    const { session } = await answered(host);
    expect((await host.listTimelines({ caller: ann, sessionId: session.id })).items).toHaveLength(1);
    expect((await host.getTranscript({ caller: ann, sessionId: session.id })).items).toHaveLength(1);
    expect((await host.listSummaries({ caller: ann, sessionId: session.id })).items).toEqual([]);
    expect(await host.listSubAgentSessions({ caller: ann, sessionId: session.id })).toEqual([]);
    for (const read of [
      () => host.listTimelines({ caller: bob, sessionId: session.id }),
      () => host.getTranscript({ caller: bob, sessionId: session.id }),
      () => host.listSummaries({ caller: bob, sessionId: session.id }),
      () => host.listSubAgentSessions({ caller: bob, sessionId: session.id }),
    ]) {
      expect(await code(read())).toBe("session_not_found");
    }
  });

  test("branch from a message copies the turns into a new session of the caller", async () => {
    const host = await open();
    const { session, messageId } = await answered(host);
    const branch = await host.branchFromMessage({ caller: ann, sessionId: session.id, messageId });
    expect([branch.copiedTurns, branch.session.forkedFromSessionId, branch.session.ownerId]).toEqual([1, session.id, "ann"]);
    expect(await code(host.branchFromMessage({ caller: ann, sessionId: session.id, messageId: "nope" }))).toBe("message_not_found");
    expect(await code(host.branchFromMessage({ caller: bob, sessionId: session.id, messageId }))).toBe("session_not_found");
  });

  test.each([
    ["regenerate", "startRegenerate", "hi", "regenerate"],
    ["edit", "startEdit", "hello again", "edit"],
  ] as const)("%s returns a pending turn on a new branch and runs it in the background", async (_name, method, asked, reason) => {
    const host = await open();
    const { session, turn } = await answered(host);
    const input = { caller: ann, sessionId: session.id, turnId: turn.id };
    const started = await (method === "startEdit" ? host.startEdit({ ...input, message: "hello again" }) : host.startRegenerate(input));
    expect([started.turn.state, started.timeline.branchReason, started.session.activeTimelineId]).toEqual(["pending", reason, started.timeline.id]);
    expect([started.sharedTurns, JSON.stringify(started.userMessage).includes(asked)]).toEqual([0, true]);
    expect(await ended(host, session.id, started.turn.id)).toBe("final_answer");
    const run = (await host.getTranscript({ caller: ann, sessionId: session.id, timelineId: started.timeline.id })).items.at(-1);
    expect(JSON.stringify(run?.messages[0]?.message)).toContain(asked);
  });

  test("regenerate and edit refuse before anything is written", async () => {
    const host = await open();
    const { session, turn } = await answered(host);
    for (const [who, turnId, expected] of [
      [bob, turn.id, "session_not_found"],
      [ann, "nope", "user_message_not_found"],
    ] as const) {
      expect(await code(host.startRegenerate({ caller: who, sessionId: session.id, turnId }))).toBe(expected);
    }
    expect((await host.listTimelines({ caller: ann, sessionId: session.id })).items).toHaveLength(1);
  });
});

describe("host feedback methods", () => {
  const verified = SessionFeedbackTrust.Verified;
  const claimed = SessionFeedbackTrust.Claimed;

  test("rate, read, edit and remove a turn's rating, and a message's", async () => {
    const host = await open();
    const { session, turn, messageId } = await answered(host);
    for (const target of [{ turnId: turn.id }, { turnId: turn.id, messageId }]) {
      const base = { caller: ann, sessionId: session.id, attribution: { surface: "web" }, ...target };
      const rated = await host.rateFeedback({ ...base, rating: 3, comment: "good" }, verified);
      expect([rated.changed, rated.tally["3"], rated.feedback.trust]).toEqual([true, 1, "verified"]);
      expect((await host.getFeedback({ caller: ann, sessionId: session.id, ...target })).myRating).toBe(3);
      expect((await host.editFeedback({ ...base, rating: 1, comment: null }, verified)).feedback.comment).toBeNull();
      expect((await host.removeFeedback(base, verified)).removed).toBe(true);
      expect((await host.removeFeedback(base, verified)).removed).toBe(false);
    }
  });

  test("a claimed write never changes a verified rating; the trust is the server's argument", async () => {
    const host = await open();
    const { session, turn } = await answered(host);
    const base = { caller: ann, sessionId: session.id, turnId: turn.id, attribution: { surface: "cli" } };
    await host.rateFeedback({ ...base, rating: 3 }, verified);
    for (const write of [
      () => host.rateFeedback({ ...base, rating: 1 }, claimed),
      () => host.editFeedback({ ...base, rating: 1 }, claimed),
      () => host.removeFeedback(base, claimed),
    ]) {
      expect(await code(write())).toBe("attribution_rejected");
    }
  });

  test.each([
    ["another caller", bob, "web", 3, "session_not_found"],
    ["a service", robot, "web", 3, "rater_not_a_person"],
    ["an empty surface", ann, "", 3, "invalid_input"],
    ["a rating of 4", ann, "web", 4, "invalid_input"],
  ] as const)("rating is refused for %s", async (_name, who, surface, rating, expected) => {
    const host = await open();
    const { session, turn } = await answered(host);
    const input = { caller: who, sessionId: session.id, turnId: turn.id, attribution: { surface }, rating: rating as 3 };
    expect(await code(host.rateFeedback(input, claimed))).toBe(expected);
  });

  test("a message of the user is not rateable, and an unknown one is not found", async () => {
    const host = await open();
    const { session, turn } = await answered(host);
    const user = (await host.getTranscript({ caller: ann, sessionId: session.id })).items[0]?.messages.find((item) => item.message.role === AiRole.USER);
    const base = { caller: ann, sessionId: session.id, turnId: turn.id, attribution: { surface: "web" }, rating: 2 as const };
    expect(await code(host.rateFeedback({ ...base, messageId: user?.id ?? "" }, claimed))).toBe("message_not_rateable");
    expect(await code(host.rateFeedback({ ...base, messageId: "nope" }, claimed))).toBe("message_not_found");
  });
});
