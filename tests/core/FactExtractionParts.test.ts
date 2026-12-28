import { expect, test } from "bun:test";

import { aiMessageFromText, AiRole } from "@agent-harness/core/Messages";
import { textInTextOut } from "@agent-harness/core/models/Capabilities";
import { factExtraction } from "@agent-harness/core/operations/Facts";
import { ScriptedGenerator, answer, chatSaid } from "../agent/EngineSupport";

test("a turn larger than the model's input is read in parts, and a fact is kept once", async () => {
  const fact = (id: string) => answer(JSON.stringify({ facts: [{ kind: "fact", text: "Ann deploys on Fridays", from_messages: [id] }] }));
  const model = new ScriptedGenerator(fact("m1"));
  model.capabilities = async () => textInTextOut({ contextTokens: 8_000, outputTokens: 2_000 });
  const messages = [1, 2, 3].map((n) => aiMessageFromText(AiRole.USER, `message ${n} ${"word ".repeat(3_000)}`, { id: `m${n}` }));

  const made = await factExtraction("fake:model", messages, { client: model });

  expect(model.calls).toBeGreaterThan(1);
  const read = model.requests.map((request) => chatSaid(request).map((one) => one.text).join()).join();
  for (const n of [1, 2, 3]) expect(read).toContain(`message ${n} `);
  expect("items" in made && made.items.length).toBe(1);
});
