import { describe, expect, test } from "bun:test";

import { createDemoBackend } from "@agent-harness/app/demo/Backend";
import { MODEL_LABEL } from "@agent-harness/app/features/chat/Settings";
import { effectiveModelOf, recordModel } from "@agent-harness/app/features/chat/SessionModel";


const DEMO_MODEL = "demo:fast";

describe("recording the model of a new session", () => {
  test.each([
    ["no choice: the model the settings resolve", {}, { [MODEL_LABEL]: DEMO_MODEL }],
    ["no choice: the other labels stay", { team: "blue" }, { team: "blue", [MODEL_LABEL]: DEMO_MODEL }],
    ["a choice is kept", { [MODEL_LABEL]: "demo:careful" }, { [MODEL_LABEL]: "demo:careful" }],
  ])("%s", async (_what, labels, expected) => {
    const demo = createDemoBackend({ validate: true });
    const created = await demo.client.sessions.create({ labels });
    await recordModel(demo.client, created.session);
    expect((await demo.client.sessions.get({ sessionId: created.session.id })).session.labels).toEqual(expected);
    demo.client.close();
  });

  test("the model the settings resolve is read from the effective layer", () => {
    expect(effectiveModelOf({ effective: { agent: { generation: { text: { model: "x:y" } } } } } as never)).toBe("x:y");
    expect(effectiveModelOf({ effective: {} } as never)).toBe("");
  });
});
