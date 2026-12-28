import { describe, expect, test } from "bun:test";

import { SteerSentKind, coordinateSteers, type SteerSent } from "@agent-harness/agent/Authoring";
import { AiSteering, aiSteer } from "@agent-harness/agent/engine/Steering";
import { AiAgentCommandName } from "@agent-harness/agent/events/Kinds";
import { AiSteerDeliveryUncertainty } from "@agent-harness/agent/harness/Services";
import { AiRole, aiMessageFromText } from "@agent-harness/core";

type Sent = SteerSent | "silent";

function world(answers: readonly Sent[], settleMs: number | null = null) {
  const steering = new AiSteering();
  const log: string[] = [];
  let cancel = (): void => undefined;
  const cancellation = { requested: null as string | null, wait: () => new Promise<void>((resolve) => (cancel = resolve)) };
  const attempt = {
    beginWrite: async () => true,
    accept: async () => (log.push("accept"), true),
    release: async () => (log.push("release"), true),
    uncertain: async (cause: string) => (log.push(`uncertain:${cause}`), true),
  };
  const step = { steering, files: null, cancellation, steerDelivery: { reserve: async () => attempt } };
  let index = 0;
  const steers = coordinateSteers({ messages: [], turn: { messages: [] } } as never, step as never, {
    ready: () => true,
    settleMs: () => settleMs,
    send: ({ text }) => {
      log.push(`send:${text.includes("two") ? "two" : "one"}`);
      const answer = answers[index++] ?? "silent";
      return answer === "silent" ? new Promise<SteerSent>(() => undefined) : Promise.resolve(answer);
    },
  });
  const submit = (text: string) => steering.submit(aiSteer(AiAgentCommandName.Inject, aiMessageFromText(AiRole.USER, text, { id: text })));
  const settled = () => Bun.sleep(30);
  return { steers, steering, log, submit, settled, cancel: () => { cancellation.requested = "stop"; cancel(); } };
}

describe("every steer port follows one contract", () => {
  test("accepted steers are sent in order and acknowledged once each", async () => {
    const w = world([{ kind: SteerSentKind.Accepted }, { kind: SteerSentKind.Accepted }]);
    w.steers.start();
    w.submit("one");
    w.submit("two");
    await w.settled();
    expect(w.log).toEqual(["send:one", "accept", "send:two", "accept"]);
    expect(w.steering.takeDelivered()).toHaveLength(2);
  });

  test.each([
    { name: "unused is released", sent: { kind: SteerSentKind.Unused }, settled: "release" },
    { name: "uncertain is held", sent: { kind: SteerSentKind.Uncertain, cause: AiSteerDeliveryUncertainty.AmbiguousWrite }, settled: "uncertain:ambiguous_write" },
  ] as const)("$name, and keeps the steers behind it queued", async ({ sent, settled }) => {
    const w = world([sent]);
    w.steers.start();
    w.submit("one");
    w.submit("two");
    await w.settled();
    expect(w.log).toEqual(["send:one", settled]);
    expect(w.steering.takeDelivered()).toHaveLength(0);
  });

  test.each([
    { name: "no answer in time", settleMs: 5, end: () => undefined, cause: "deadline" },
    { name: "the person cancels", settleMs: null, end: (w: ReturnType<typeof world>) => w.cancel(), cause: "ambiguous_write" },
    { name: "the process exits", settleMs: null, end: (w: ReturnType<typeof world>) => w.steers.stop(AiSteerDeliveryUncertainty.TerminalExit), cause: "terminal_exit" },
  ])("a steer in flight when $name is held", async ({ settleMs, end, cause }) => {
    const w = world(["silent"], settleMs);
    w.steers.start();
    w.submit("one");
    await w.settled();
    end(w);
    await w.steers.close();
    expect(w.log).toEqual(["send:one", `uncertain:${cause}`]);
  });
});
