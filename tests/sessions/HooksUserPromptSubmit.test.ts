import { describe, expect, test } from "bun:test";

import { HookDecisionKind, HookDispatcher, HookEvent, HookFailure } from "@agent-harness/agent";
import type { HookHandler, HookPayload } from "@agent-harness/agent";
import { AiRole, aiMessageFromText, aiMessageText } from "@agent-harness/core/Messages";
import type { AiMessage } from "@agent-harness/core/Messages";
import { SessionRefused } from "@agent-harness/sessions/Errors";
import { sendMessage } from "@agent-harness/sessions/services/SessionQueue";
import { createSessionEnv } from "@agent-harness/sessions/services/Support";
import { ScriptedGenerator, answer } from "../agent/EngineSupport";
import { fresh, seedSession } from "../db/support";
import { ann, sourceOf } from "./ServicesCSupport";

/** A session of tenant `acme` whose env has a dispatcher (or none); `gate` registers a gate of `user_prompt_submit`. */
async function world(withHooks = true) {
  const made = fresh();
  const seeded = await seedSession(made.uow, { ownerId: "ann", tenant: "acme" });
  await made.uow.commit();
  const dispatcher = new HookDispatcher();
  const env = createSessionEnv({
    uow: made.uow,
    clock: made.clock,
    agents: sourceOf(new ScriptedGenerator(answer("hi")), { clock: made.clock }),
    heartbeatSeconds: 0,
    hooks: withHooks ? dispatcher : null,
  });
  const seen: HookPayload[] = [];
  const gate = (handler: HookHandler, options: { matcher?: string; failure?: HookFailure; id?: string } = {}): void => {
    dispatcher.register({
      id: options.id ?? "screen",
      event: HookEvent.UserPromptSubmit,
      kind: "gate",
      matcher: options.matcher,
      failure: options.failure,
      handler: (payload, call) => {
        seen.push(payload);
        return handler(payload, call);
      },
    });
  };
  const send = async (message: string | AiMessage = "hello world") => await sendMessage(env, { caller: ann, sessionId: seeded.session.id, message });
  const stored = async (): Promise<string[]> => (await made.uow.requests.ofSession(seeded.session.id)).map((request) => aiMessageText(request.content));
  return { ...made, ...seeded, env, gate, seen, send, stored };
}

const refusal = async (promise: Promise<unknown>): Promise<SessionRefused> => {
  try {
    await promise;
  } catch (error) {
    return error as SessionRefused;
  }
  throw new Error("the send was not refused");
};

describe("user_prompt_submit gates a message before it is stored", () => {
  test("the payload carries the prompt, the author, the session type and the files' names, never bytes", async () => {
    const w = await world();
    w.gate(() => ({ decision: HookDecisionKind.Allow }));
    const file = { kind: "file" as const, mediaType: "application/pdf", name: "report", source: { kind: "uri" as const, uri: "https://x.test/secret.pdf" } };
    const message = { ...aiMessageFromText(AiRole.USER, "see this"), content: [{ kind: "text" as const, text: "see this" }, file] };
    await w.send(message);
    expect(w.seen[0]).toMatchObject({
      event: "user_prompt_submit",
      session_id: w.session.id,
      tenant: "acme",
      turn_id: null,
      seq: null,
      prompt: "see this",
      author_id: "ann",
      session_type: "chat",
      attachments: [{ name: "report", media_type: "application/pdf" }],
    });
    expect(JSON.stringify(w.seen[0])).not.toContain("secret.pdf");
  });

  test("the payload is after the screen and the redactor", async () => {
    const w = await world();
    w.gate(() => undefined);
    const env = { ...w.env, screen: (text: string) => text.replace("hello", "[x]"), redactor: { register: () => true, scrub: (text: string) => text.replace("world", "[secret:w]") } };
    await sendMessage(env, { caller: ann, sessionId: w.session.id, message: "hello world" });
    expect(w.seen[0]?.["prompt"]).toBe("[x] [secret:w]");
  });

  test("allow and defer store the message as it was", async () => {
    const w = await world();
    w.gate(() => ({ decision: HookDecisionKind.Allow }));
    await w.send();
    expect(await w.stored()).toEqual(["hello world"]);
  });

  test.each([
    ["block", { decision: HookDecisionKind.Block, reason: "no secrets here" }, "no secrets here"],
    ["ask", { decision: HookDecisionKind.Ask, reason: "contains a name" }, "approval"],
    ["a modified prompt that is not text", { modified_input: { a: 1 } }, "not text"],
  ])("%s refuses with hook_blocked and stores nothing", async (_name, decision, text) => {
    const w = await world();
    w.gate(() => decision);
    const refused = await refusal(w.send());
    expect(refused).toBeInstanceOf(SessionRefused);
    expect(refused.code).toBe("hook_blocked");
    expect(refused.message).toContain(text);
    expect(await w.stored()).toEqual([]);
  });

  test.each([
    ["closed", HookFailure.Closed, true],
    ["open", HookFailure.Open, false],
  ])("a gate that throws, failing %s, %s", async (_name, failure, blocked) => {
    const w = await world();
    w.gate(() => {
      throw new Error("boom");
    }, { failure });
    if (blocked) {
      expect((await refusal(w.send())).code).toBe("hook_blocked");
    } else {
      await w.send();
      expect(await w.stored()).toEqual(["hello world"]);
    }
  });

  test("a modified prompt replaces the text and keeps the files", async () => {
    const w = await world();
    w.gate(() => ({ modified_input: "clean" }));
    const file = { kind: "file" as const, mediaType: "application/pdf", name: "a", source: { kind: "uri" as const, uri: "https://x.test/a.pdf" } };
    const sent = await w.send({ ...aiMessageFromText(AiRole.USER, "dirty"), content: [{ kind: "text" as const, text: "dirty" }, file] });
    expect(sent.request.content.content.map((part) => part.kind)).toEqual(["text", "file"]);
    expect(await w.stored()).toEqual(["clean"]);
  });

  test("added context follows the prompt as a labelled text part of the same message", async () => {
    const w = await world();
    w.gate(() => ({ additional_context: "the user is on the free plan" }));
    const sent = await w.send();
    expect(sent.request.content.content).toHaveLength(2);
    expect(await w.stored()).toEqual(["hello world\n[context from hook screen]\nthe user is on the free plan"]);
  });

  test("a hook for another session type is not called", async () => {
    const w = await world();
    w.gate(() => ({ decision: HookDecisionKind.Block, reason: "no" }), { matcher: "batch" });
    await w.send();
    expect(w.seen).toEqual([]);
    expect(await w.stored()).toEqual(["hello world"]);
  });

  test("with no dispatcher the send is unchanged", async () => {
    const w = await world(false);
    await w.send();
    expect(await w.stored()).toEqual(["hello world"]);
  });
});
