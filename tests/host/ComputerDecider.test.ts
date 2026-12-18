import { describe, expect, test } from "bun:test";
import type { Bus } from "@agent-harness/event-bus";
import type { IComputerGeneration } from "@agent-harness/kernel";
import { DECIDER_PROMPT, DeciderRisk, decideAction, deciderMessage, type DeciderVerdict } from "../../packages/host/src/computer/Decider";
import { GateRule } from "../../packages/host/src/computer/Gate";
import { createComputerAutomationPort, type ComputerPortDeps } from "../../packages/host/src/computer/Port";

const answerOf = (text: string) => ({ message: { role: "assistant", content: [{ kind: "text", text }] }, stopReason: "end_turn", usage: {}, caller: null });
const errorOf = () => ({ code: "x", retryable: false, kind: "provider", message: "down" });

/** A fake AiClient: `generate` returns a thenable that settles as the case says. */
function client(behaviour: () => Promise<unknown> | unknown) {
  const seen: { request?: unknown; canceled: boolean } = { canceled: false };
  const fake = { generate: (request: unknown) => { seen.request = request; return { then: (ok: (v: unknown) => unknown, bad: (e: unknown) => unknown) => Promise.resolve().then(behaviour).then(ok, bad), cancel: () => { seen.canceled = true; return true; } }; } };
  return { client: fake as never, seen };
}
const config = { model: "m", timeoutMs: 50 };
const click = { kind: "click", element: { role: "button", name: "Bold" } };

describe("the computer action decider, rule 3", () => {
  test.each<[string, () => Promise<unknown> | unknown]>([
    ["malformed JSON", () => answerOf("not json")],
    ["a missing field", () => answerOf('{"risk":"low"}')],
    ["an unknown risk", () => answerOf('{"risk":"none","step_done":true}')],
    ["an extra field", () => answerOf('{"risk":"low","step_done":true,"why":"x"}')],
    ["a risk that is not low", () => answerOf('{"risk":"medium","step_done":true}')],
    ["a step that is not done", () => answerOf('{"risk":"low","step_done":false}')],
    ["an empty answer", () => answerOf("")],
    ["a client error value", () => errorOf()],
    ["a client reject", () => Promise.reject(new Error("boom"))],
    ["a client throw", () => { throw new Error("boom"); }],
    ["a late answer", () => new Promise(resolve => setTimeout(() => resolve(answerOf('{"risk":"low","step_done":true}')), 300))],
  ])("%s is ask", async (_name, behaviour) => {
    const verdict = await decideAction(click, { client: client(behaviour).client, config });
    expect(verdict).toMatchObject({ verdict: "ask", rule: GateRule.ConfirmDecider });
  });

  test("no model configured is ask and the client is not called", async () => {
    const fake = client(() => answerOf('{"risk":"low","step_done":true}'));
    expect((await decideAction(click, { client: fake.client })).verdict).toBe("ask");
    expect((await decideAction(click, { config })).verdict).toBe("ask");
    expect(fake.seen.request).toBeUndefined();
  });

  test("a late answer cancels the call", async () => {
    const fake = client(() => new Promise(resolve => setTimeout(resolve, 300)));
    await decideAction(click, { client: fake.client, config });
    expect(fake.seen.canceled).toBe(true);
  });

  test.each(["", "```json\n"])("a well-formed low answer is allow (prefix %j)", async prefix => {
    const body = `${prefix}{"risk":"${DeciderRisk.Low}","step_done":true}${prefix === "" ? "" : "\n```"}`;
    expect(await decideAction(click, { client: client(() => answerOf(body)).client, config })).toEqual({ verdict: "allow" });
  });

  test("the prompt carries the action, window and element but never the typed text", () => {
    const message = deciderMessage({ kind: "type", text: "pw {{secret:bank}}\nmore", window: { title: "Notes" }, element: { role: "edit", name: "Body" } });
    expect(message).toContain("Notes");
    expect(message).toContain("edit");
    expect(message).toContain("line break: yes");
    expect(message).not.toContain("secret");
    expect(DECIDER_PROMPT).not.toContain("secret");
  });
});

/** The port over fakes, with a spy decider. */
function portWith(decider: ComputerPortDeps["decider"]) {
  const seen: unknown[] = [];
  const session = { id: "s1", tenant: "t", sessionType: "chat" };
  const services = { sessionId: "s1", turnId: "turn1", run: async (_s: unknown, work: (env: unknown) => unknown) => work({}) };
  const deps = {
    relay: { authority: () => ({ tenant: "t", controller: { controllerInstanceId: "c1", controllerEpoch: 1 } }) },
    bus: async () => ({}) as Bus,
    turn: () => ({ session, services }),
    os: () => true,
    elevated: () => false,
    restriction: async () => undefined,
    ops: { prepare: async (_env: unknown, input: unknown) => { seen.push(input); return { id: "a1" }; } },
    ...(decider === undefined ? {} : { decider }),
  } as unknown as ComputerPortDeps;
  return { generation: createComputerAutomationPort(deps).begin("s1", "turn1") as IComputerGeneration, seen };
}
const caller = { kind: "user", id: "u" } as never;
const prepare = (generation: IComputerGeneration, action: Record<string, unknown>) => generation.prepare({ callId: "c", caller, action } as never);
const askVerdict: DeciderVerdict = { verdict: "ask", rule: GateRule.ConfirmDecider, text: `rule ${GateRule.ConfirmDecider}: this action was not done.` };

describe("the decider in the port", () => {
  test("no decider is the old behaviour", async () => {
    const { generation, seen } = portWith(undefined);
    await prepare(generation, { kind: "click", elementRef: "e1" });
    expect(seen).toHaveLength(1);
  });

  test("an allow reaches the journal", async () => {
    const { generation, seen } = portWith(async () => ({ verdict: "allow" }));
    await prepare(generation, { kind: "click", elementRef: "e1" });
    expect(seen).toHaveLength(1);
  });

  test.each<[string, () => Promise<DeciderVerdict>]>([
    ["an ask", async () => askVerdict],
    ["a throw", async () => { throw new Error("boom"); }],
  ])("%s refuses with gate_denied and never reaches the journal", async (_name, decider) => {
    const { generation, seen } = portWith(decider);
    await expect(prepare(generation, { kind: "click", elementRef: "e1" })).rejects.toThrow(/gate_denied.*confirm_decider/);
    expect(seen).toHaveLength(0);
  });

  test.each<[string, Record<string, unknown>, RegExp]>([
    ["a gate deny", { kind: "key", key: "Alt+F4" }, /hard_deny_destructive_combo/],
    ["a gate confirm", { kind: "key", key: "Enter" }, /confirm_line_break/],
  ])("%s never reaches the decider", async (_name, action, rule) => {
    let calls = 0;
    const { generation } = portWith(async () => { calls++; return { verdict: "allow" }; });
    await expect(prepare(generation, action)).rejects.toThrow(rule);
    expect(calls).toBe(0);
  });

  test("a read action never reaches the decider", async () => {
    let calls = 0;
    const { generation, seen } = portWith(async () => { calls++; return askVerdict; });
    await prepare(generation, { kind: "apps" });
    expect(calls).toBe(0);
    expect(seen).toHaveLength(1);
  });
});
