import { afterEach, expect, test } from "bun:test";
import { createRef } from "react";

import { entryOf, harnessEntries } from "@agent-harness/app/features/chat/Models";
import { ModelList } from "@agent-harness/app/features/models/ModelPicker";
import { LimitsView } from "@agent-harness/app/features/models/LimitsView";

import { cleanup, render } from "./Dom";

afterEach(cleanup);

test("cards expose all three quantities, including unknown prompt and non-text output", () => {
  const view = render(<LimitsView limits={{ contextTokens: 131072, outputModalities: ["embeddings"] }} />);
  expect(view.getByText("Max prompt").title).toContain("Maximum input tokens");
  expect(view.getByLabelText("Token limits").textContent).toBe("Context131,072Max promptUnknownMax outputN/A");
});

test("provider and harness picker rows show independent limits and unknown aliases", () => {
  const provider = entryOf({ address: "local:exact", name: "Exact", providerId: "local", maxPromptTokens: 96000, capabilities: { input: { maxTokens: 131072 }, output: { maxTokens: 32768 } } });
  const harness = harnessEntries([{ harnessId: "claude_code", name: "Claude Code", models: [{ id: "sonnet", name: "Sonnet", isDefault: true }] }]);
  const view = render(<ModelList input={createRef<HTMLInputElement>()} entries={[provider, ...harness]} value="" onChoose={() => undefined} storageKey="limits-test" />);
  const rows = [...view.container.querySelectorAll("button[data-row]")];
  expect(rows.map((one) => one.querySelector('[aria-label="Token limits"]')?.textContent)).toEqual(["Context UnknownPrompt UnknownOutput Unknown", "Context 131,072Prompt 96,000Output 32,768"]);
});
