/**
 * `AiModelSelection`: which model to run, beside the settings to run it with. The one place settings meet a model.
 *
 * Settings (`AiTextGenerationSettings`, `AiEmbeddingGenerationSettings`) know nothing of a model, so the same settings
 * can be pinned by a layer, held constant by an eval, or run on another model. A selection is a kind's settings plus the
 * association, as one flat value: the knobs sit directly on it, next to `model`.
 *
 *     const selection = textSelection({ model: "bedrock-eu:sonnet", temperature: 0.2 });
 *     selection.model; selection.temperature;   // one level, not selection.settings.temperature
 *     selectionSettings(selection);                // the model-free AiTextGenerationSettings, to run on another model
 *
 * The association (`model`) is added once and every kind has it; the knobs stay in the settings objects. Every field is
 * sparse: a layer that leaves `model` out inherits it, and each knob merges on its own (`merged` in `../Base`), so an
 * agent, a type and a session each set only what they mean to.
 *
 * Python tells the two kinds apart by class; a TS value has none, so each selection carries a `kind` tag (`text` or
 * `embedding`) that is not a knob. Build one with `textSelection` / `embeddingSelection`.
 *
 * `AiClient.bind` turns a selection into the settings a call runs with (`AiResolvedTextSettings` and the like): it
 * resolves the model, takes what the model's defaults give for every knob left unset, and completes what a call needs.
 */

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

/** The association, for a kind to mix in: which model, as a `<provider>:<model>` address. None inherits. */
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

/** Any kind's selection. */
export type AiModelSelection = AiTextSelection | AiEmbeddingSelection;

/** A text selection, validated: the knobs of `AiTextGenerationSettings` plus `model`. */
export function textSelection(values: z.input<typeof AiTextSelectionObject> = {}): AiTextSelection {
  return AiTextSelectionSchema.parse(values);
}

/** An embedding selection, validated: the knobs of `AiEmbeddingGenerationSettings` plus `model`. */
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

/** The knobs that were set, as the keywords a model call takes. */
export function selectionKnobs(selection: AiModelSelection): Record<string, unknown> {
  return knobsOf(selection, selection.kind === "text" ? AI_TEXT_KNOBS : AI_EMBEDDING_KNOBS);
}

/** The same knobs with no model: what to hold constant while the model changes. */
export function selectionSettings(selection: AiTextSelection): AiTextGenerationSettings;
export function selectionSettings(selection: AiEmbeddingSelection): AiEmbeddingGenerationSettings;
export function selectionSettings(selection: AiModelSelection): AiTextGenerationSettings | AiEmbeddingGenerationSettings {
  return selection.kind === "text"
    ? AiTextGenerationSettingsSchema.parse(selectionKnobs(selection))
    : AiEmbeddingGenerationSettingsSchema.parse(selectionKnobs(selection));
}

/**
 * A knob that shared a name with an association field would silently shadow it, so the kinds are checked when this
 * module loads: add a knob called `model`, or an association field named like a knob, and nothing imports.
 */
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
