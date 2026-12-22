import type { MethodResult } from "@agent-harness/client-sdk";

import type { InspectResult } from "./InspectPanel";

export type PromptSnapshotView = MethodResult<"sessions.prompt_snapshot.get">;

export type PromptStep = { readonly step: number; readonly digest: string | null };

/** Characters per token of the rough estimate (the app cannot import the core counter: its package does not export it). */
const CHARS_PER_TOKEN = 4;

/** The token estimate of a text: its length over four, rounded up. */
export const partTokenGuess = (text: string): number => Math.ceil(text.length / CHARS_PER_TOKEN);

/** The last step of the chosen turn (the newest turn when none is chosen) and the digest of its stored prompt; null when the turn made no model call. */
export function promptStepOf(inspect: InspectResult, turnId: string | null): PromptStep | null {
  const turn = inspect.turns.find((one) => one.id === turnId) ?? inspect.turns[inspect.turns.length - 1];
  const last = turn?.steps[turn.steps.length - 1];
  return last === undefined ? null : { step: last.step, digest: last.promptDigest ?? null };
}

/** The whole prompt as text: each system part under a header of its kind and name, then the tool declarations. */
export function formatPrompt(snapshot: PromptSnapshotView): string {
  const parts = snapshot.systemParts.map((part) => `## ${part.kind}: ${part.name}\n\n${part.text}`);
  const tools = snapshot.tools.map((tool) => [`### ${tool.name}`, ...(tool.description === null || tool.description === undefined ? [] : [tool.description]), JSON.stringify(tool.parameters, null, 2)].join("\n"));
  return [...parts, ["## Tools", ...tools].join("\n\n")].join("\n\n");
}
