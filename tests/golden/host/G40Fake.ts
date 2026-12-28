import { consumerRows } from "@agent-harness/api/ConsumerPlugins";
import { OPERATION_MODELS_ENV } from "@agent-harness/app-scripts/ModelSource";
import { OPERATIONS } from "@agent-harness/core/operations/Names";

const SELECTION_REPLY = JSON.stringify({ skills: [], tools: [], reason: "No extra tools or skills are needed." });
const TITLE_REPLY = JSON.stringify({ title: "Hello" });
const FACTS_REPLY = JSON.stringify({ facts: [] });

export const G40_OPERATION_MODELS = {
  [OPERATIONS["catalogue.select"].id]: "golden-select:scripted",
  [OPERATIONS["title.generate"].id]: "golden-title:scripted",
  [OPERATIONS["memory.extract"].id]: "golden-facts:scripted",
} as const;

function fakeRow(rowId: string, providerId: string, replies: readonly string[]): Record<string, unknown> {
  return {
    id: rowId,
    module: "@agent-harness/plugin-providers/Fake",
    options: { id: providerId, model: "scripted", cycle: true, replies },
  };
}

/** Consumer rows plus request-specific scripted providers for the operation calls a CLI turn makes. */
export function g40FakeRows(dataDir: string): readonly Record<string, unknown>[] {
  return [
    ...consumerRows(dataDir),
    fakeRow("golden-select", "golden-select", [SELECTION_REPLY]),
    fakeRow("golden-title", "golden-title", [TITLE_REPLY]),
    fakeRow("golden-facts", "golden-facts", [FACTS_REPLY]),
  ];
}

export function g40FakeEnv(env: Readonly<Record<string, string>> = {}): Record<string, string> {
  return { ...env, [OPERATION_MODELS_ENV]: JSON.stringify(G40_OPERATION_MODELS) };
}
