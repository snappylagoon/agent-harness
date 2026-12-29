import { expect, test } from "bun:test";

import { aiMessageFromText, AiRole } from "@agent-harness/core/Messages";
import { textInTextOut } from "@agent-harness/core/models/Capabilities";
import { turnSummary } from "@agent-harness/core/operations/TurnSummary";
import { ScriptedGenerator, answer, chatSaid } from "../agent/EngineSupport";

test("a turn larger than the model's input is summarized in parts, each part updating the summary", async () => {
  const model = new ScriptedGenerator(...[1, 2, 3].map((n) => answer(JSON.stringify({ summary: `summary ${n}` }))));
  model.capabilities = async () => textInTextOut({ contextTokens: 8_000, outputTokens: 2_000 });
  const messages = [1, 2, 3].map((n) => aiMessageFromText(AiRole.USER, `message ${n} ${"word ".repeat(4_000)}`, { id: `m${n}` }));

  const made = await turnSummary("fake:model", messages, { client: model });

  const read = model.requests.map((request) => chatSaid(request).map((one) => one.text).join());
  expect(read.length).toBe(3);
  for (const [index, text] of read.entries()) expect(text).toContain(`message ${index + 1} `);
  expect(read[2]).toContain("<previous_summary>\nsummary 2\n</previous_summary>");
  expect("text" in made && made.text).toBe("summary 3");
});
