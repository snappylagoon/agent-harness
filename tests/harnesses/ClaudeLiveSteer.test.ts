import { expect, test } from "bun:test";

import { AiSteering, aiSteer } from "@agent-harness/agent/engine/Steering";
import { AiAgentCommandName } from "@agent-harness/agent/events/Kinds";
import { aiMessageFromText, AiRole } from "@agent-harness/core";
import { newId } from "@agent-harness/core/Authoring";
import { isClaudeUuid } from "../../packages/harnesses/src/bindings/ClaudeCode";
import { claudeLiveSteer } from "../../packages/harnesses/src/claude/LiveSteer";

const run = async (lifecycle: (uuid: string) => readonly string[]) => {
  const steering = new AiSteering();
  const written: string[] = [];
  const input = { frames: [], handle: { write: async (frame: string) => void written.push(frame), end: async () => undefined } };
  const context = { settings: {}, messages: [], turn: { messages: [] } };
  const cancellation = { requested: null, wait: () => new Promise<void>(() => undefined) };
  const live = claudeLiveSteer(context as never, { steering, files: null, cancellation } as never, input as never);
  // The CLI's first output line shows its input is open.
  live.read("{}");
  steering.submit(aiSteer(AiAgentCommandName.Inject, aiMessageFromText(AiRole.USER, "also this", { id: "m1" })));
  for (let i = 0; i < 100 && written.length === 0; i += 1) await Bun.sleep(5);
  for (const line of lifecycle(JSON.parse(written[0] ?? "{}").uuid)) live.read(line);
  await live.close();
  return { written, delivered: steering.takeDelivered().length };
};
const state = (uuid: string, value: string) => JSON.stringify({ type: "command_lifecycle", command_uuid: uuid, state: value });

test("starting a different command leaves the steer unacknowledged", async () => {
  const out = await run((uuid) => {
    expect(isClaudeUuid(uuid)).toBe(true);
    return [state(newId(), "started")];
  });
  expect(out.delivered).toBe(0);
});

test.each([
  { name: "the CLI started it", states: ["queued", "started"], delivered: 1 },
  { name: "the process ended with it only queued", states: ["queued"], delivered: 0 },
])("a steer is delivered only when $name", async ({ states, delivered }) => {
  const out = await run((uuid) => states.map((value) => state(uuid, value)));
  expect(out.written[0]).toContain("also this");
  expect(out.delivered).toBe(delivered);
});
