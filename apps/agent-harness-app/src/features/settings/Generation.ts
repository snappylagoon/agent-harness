import { getIn } from "./TypeSettings";
import type { Dict } from "./TypeSettings";


/**
 * The call settings a person can set on a type, a session or (as defaults) a model.
 * Each is a key of `agent.generation.text` and is spelled as `AiTextGenerationSettingsObject` spells it (camelCase, no other key allowed).
 */
export const GenerationKnob = {
  MaxOutputTokens: "maxOutputTokens",
  UseModelMaxOutput: "useModelMaxOutput",
  MaxOutputPercent: "maxOutputPercent",
  Temperature: "temperature",
  TopP: "topP",
  StopSequences: "stopSequences",
  Seed: "seed",
  ReasoningBudget: "reasoningBudgetTokens",
} as const;
export type GenerationKnob = (typeof GenerationKnob)[keyof typeof GenerationKnob];

export const GENERATION_PREFIX = "agent.generation.text";
export const generationPath = (knob: GenerationKnob): string => `${GENERATION_PREFIX}.${knob}`;

/** What a knob holds: this decides how its text is read. */
export const KnobShape = { Count: "count", Percent: "percent", Flag: "flag", Fraction: "fraction", WholeNumber: "whole_number", Lines: "lines" } as const;
export type KnobShape = (typeof KnobShape)[keyof typeof KnobShape];

export type GenerationField = {
  readonly knob: GenerationKnob;
  readonly label: string;
  readonly help: string;
  readonly shape: KnobShape;
  readonly placeholder: string;
};

export const GENERATION_FIELDS: readonly GenerationField[] = [
  { knob: GenerationKnob.MaxOutputTokens, label: "Max output tokens", help: "The most tokens one reply may have. A reply that reaches it is cut off.", shape: KnobShape.Count, placeholder: "Model default" },
  { knob: GenerationKnob.UseModelMaxOutput, label: "Use the model's own maximum", help: "Let every reply use as many tokens as the model allows. Wins over the two settings near it.", shape: KnobShape.Flag, placeholder: "Off" },
  { knob: GenerationKnob.MaxOutputPercent, label: "Max output (% of the model's maximum)", help: "A share of what the model allows, from 1 to 100. Wins over Max output tokens.", shape: KnobShape.Percent, placeholder: "Not set" },
  { knob: GenerationKnob.Temperature, label: "Temperature", help: "Low is steady, high is varied. From 0 to 1.", shape: KnobShape.Fraction, placeholder: "Model default" },
  { knob: GenerationKnob.TopP, label: "Top P", help: "Only the likeliest words that add up to this share are considered. From 0 to 1.", shape: KnobShape.Fraction, placeholder: "Model default" },
  { knob: GenerationKnob.StopSequences, label: "Stop sequences", help: "The reply ends when it would write one of these. One per line.", shape: KnobShape.Lines, placeholder: "None" },
  { knob: GenerationKnob.Seed, label: "Seed", help: "The same seed asks the model for the same answer to the same input. Not every model honours it.", shape: KnobShape.WholeNumber, placeholder: "Random" },
  { knob: GenerationKnob.ReasoningBudget, label: "Reasoning budget (tokens)", help: "The most tokens the model may spend thinking. Needs a reasoning level other than off, and must be below the max output tokens.", shape: KnobShape.Count, placeholder: "Model default" },
];

export type KnobValue = number | boolean | readonly string[];
export type ParsedKnob = { readonly ok: true; readonly value: KnobValue | undefined } | { readonly ok: false; readonly error: string };

const fine = (value: KnobValue | undefined): ParsedKnob => ({ ok: true, value });
const refused = (error: string): ParsedKnob => ({ ok: false, error });

/** Reads what a person typed. Blank means "not set here": the value of the layer above (or the model) applies. */
export function parseKnob(field: GenerationField, text: string): ParsedKnob {
  if (field.shape === KnobShape.Lines) {
    const lines = text.split("\n").map((line) => line.replace(/\r$/, "")).filter((line) => line !== "");
    return fine(lines.length === 0 ? undefined : lines);
  }
  const trimmed = text.trim();
  if (field.shape === KnobShape.Flag) {
    return trimmed === "" ? fine(undefined) : trimmed === "true" || trimmed === "false" ? fine(trimmed === "true") : refused(`${field.label} must be on or off.`);
  }
  if (trimmed === "") {
    return fine(undefined);
  }
  const value = Number(trimmed);
  if (!Number.isFinite(value)) {
    return refused(`${field.label} must be a number.`);
  }
  switch (field.shape) {
    case KnobShape.Count:
      return Number.isInteger(value) && value >= 1 ? fine(value) : refused(`${field.label} must be a whole number of at least 1.`);
    case KnobShape.Percent:
      return Number.isInteger(value) && value >= 1 && value <= 100 ? fine(value) : refused(`${field.label} must be a whole number from 1 to 100.`);
    case KnobShape.Fraction:
      return value >= 0 && value <= 1 ? fine(value) : refused(`${field.label} must be from 0 to 1.`);
    case KnobShape.WholeNumber:
      return Number.isInteger(value) ? fine(value) : refused(`${field.label} must be a whole number.`);
  }
}

export function knobText(value: unknown): string {
  if (Array.isArray(value)) {
    return value.map(String).join("\n");
  }
  return typeof value === "number" || typeof value === "boolean" ? String(value) : "";
}

export const knobValueOf = (config: Dict, knob: GenerationKnob): unknown => getIn(config, generationPath(knob));

/** The budget is what the model may think inside the reply, so it has to be smaller than the reply's cap. Only checked when both are known here. */
export function budgetProblem(view: Dict): string | null {
  const budget = knobValueOf(view, GenerationKnob.ReasoningBudget);
  const cap = knobValueOf(view, GenerationKnob.MaxOutputTokens);
  return typeof budget === "number" && typeof cap === "number" && budget >= cap ? "The reasoning budget must be below the max output tokens." : null;
}

export const sameKnob = (a: KnobValue | undefined, b: unknown): boolean => (Array.isArray(a) && Array.isArray(b) ? a.length === b.length && a.every((item, at) => item === b[at]) : a === b);
