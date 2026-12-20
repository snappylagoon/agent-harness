
import { z } from "zod";

import { dropNulls } from "../Base";
import {
  AI_EMBEDDING_KNOBS,
  AI_TEXT_KNOBS,
  AiEmbeddingGenerationSettingsObject,
  AiEmbeddingGenerationSettingsSchema,
  AiTextGenerationSettingsObject,
  AiTextGenerationSettingsSchema,
} from "./Settings";
import type { AiEmbeddingGenerationSettings, AiTextGenerationSettings } from "./Settings";

const ASSOCIATION = {
  model: z.string().min(1).optional(),
};

const AiTextSelectionObject = AiTextGenerationSettingsObject.extend({
  ...ASSOCIATION,
  kind: z.literal("text").default("text"),
})
  .strict();
export const AiTextSelectionSchema = z.preprocess(dropNulls, AiTextSelectionObject).readonly();
export type AiTextSelection = z.infer<typeof AiTextSelectionSchema>;

const AiEmbeddingSelectionObject = AiEmbeddingGenerationSettingsObject.extend({
  ...ASSOCIATION,
  kind: z.literal("embedding").default("embedding"),
})
  .strict();
export const AiEmbeddingSelectionSchema = z.preprocess(dropNulls, AiEmbeddingSelectionObject).readonly();
export type AiEmbeddingSelection = z.infer<typeof AiEmbeddingSelectionSchema>;

export type AiModelSelection = AiTextSelection | AiEmbeddingSelection;

export function textSelection(values: z.input<typeof AiTextSelectionObject> = {}): AiTextSelection {
  return AiTextSelectionSchema.parse(values);
}

export function embeddingSelection(values: z.input<typeof AiEmbeddingSelectionObject> = {}): AiEmbeddingSelection {
  return AiEmbeddingSelectionSchema.parse(values);
}

function knobsOf(selection: AiModelSelection, names: ReadonlySet<string>): Record<string, unknown> {
  const set: Record<string, unknown> = {};
  for (const [name, value] of Object.entries(selection)) {
    if (names.has(name) && value !== undefined) {
      set[name] = value;
    }
  }
  return set;
}

export function selectionKnobs(selection: AiModelSelection): Record<string, unknown> {
  return knobsOf(selection, selection.kind === "text" ? AI_TEXT_KNOBS : AI_EMBEDDING_KNOBS);
}

export function selectionSettings(selection: AiTextSelection): AiTextGenerationSettings;
export function selectionSettings(selection: AiEmbeddingSelection): AiEmbeddingGenerationSettings;
export function selectionSettings(selection: AiModelSelection): AiTextGenerationSettings | AiEmbeddingGenerationSettings {
  return selection.kind === "text"
    ? AiTextGenerationSettingsSchema.parse(selectionKnobs(selection))
    : AiEmbeddingGenerationSettingsSchema.parse(selectionKnobs(selection));
}

function associationsDoNotCollide(kinds: readonly { readonly name: string; readonly knobs: ReadonlySet<string> }[]): void {
  const taken = new Set([...Object.keys(ASSOCIATION), "kind"]);
  for (const kind of kinds) {
    const clash = [...taken].filter((name) => kind.knobs.has(name)).sort();
    if (clash.length > 0) {
      throw new TypeError(`${kind.name}: [${clash.join(", ")}] are both a knob and part of the association`);
    }
  }
}

associationsDoNotCollide([
  { name: "AiTextSelection", knobs: AI_TEXT_KNOBS },
  { name: "AiEmbeddingSelection", knobs: AI_EMBEDDING_KNOBS },
]);
