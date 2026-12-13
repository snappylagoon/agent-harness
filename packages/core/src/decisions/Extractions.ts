/**
 * The extractions codec: a field list in, typed values by field name out.
 *
 * Nine field kinds: `text`, `number`, `date`, `time`, `datetime`, `duration`, `list`, `estimate` and `forecast`. A value of
 * `null` is a real answer ("not in the text"); an answer of another kind than the field, a value of the wrong type, or a
 * confidence outside 0..1 is `invalid`, never coerced.
 */

import type { ExtractionsRequest, ExtractionsResult } from "@agent-harness/openrouter";

/** The wire spelling of the field kinds. */
export const FieldKind = {
  Text: "text",
  Number: "number",
  Date: "date",
  Time: "time",
  Datetime: "datetime",
  Duration: "duration",
  List: "list",
  Estimate: "estimate",
  Forecast: "forecast",
} as const;
export type FieldKind = (typeof FieldKind)[keyof typeof FieldKind];

type WireField = ExtractionsRequest["fields"][string];

/** A field to extract: its name, and the wire field (its `type` and knobs, such as `instructions`, `min`, `max`, `horizon`). */
export type ExtractionField = { readonly name: string } & WireField;

/** The request for `fields` read from `state`. */
export function extractionsRequest(options: {
  readonly model: string;
  readonly state: string;
  readonly fields: readonly ExtractionField[];
  readonly referenceDate?: string;
}): ExtractionsRequest {
  const fields: Record<string, WireField> = {};
  for (const { name, ...field } of options.fields) {
    fields[name] = field as WireField;
  }
  return {
    model: options.model,
    state: options.state,
    fields,
    ...(options.referenceDate === undefined ? {} : { reference_date: options.referenceDate }),
  };
}

/** The typed value of a field: `null` when the text does not hold it. */
export type FieldValue = string | number | readonly (string | number)[] | null;

/** The model's own odds on a reading: each absent as null. */
type ReadingOdds = { readonly confidence: number | null; readonly pNull: number | null };

export type FieldReading =
  | ({ readonly status: "ok"; readonly kind: FieldKind; readonly value: FieldValue } & ReadingOdds)
  | { readonly status: "invalid"; readonly reason: string };

const DATE = /^\d{4}-\d{2}-\d{2}$/;
const TIME = /^\d{2}:\d{2}(:\d{2}(\.\d+)?)?$/;
const DATETIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}/;

const isNumber = (value: unknown): value is number => typeof value === "number" && Number.isFinite(value);
const isText = (value: unknown): value is string => typeof value === "string";
const isScalar = (value: unknown): value is string | number => isText(value) || isNumber(value);
const matching = (pattern: RegExp) => (value: unknown): value is string => isText(value) && pattern.test(value);
const arrayOf = (item: (value: unknown) => boolean) => (value: unknown): value is readonly (string | number)[] =>
  Array.isArray(value) && value.every(item);

/** What a value of each kind must be, when it is not null. */
const VALUE_CHECKS: Readonly<Record<FieldKind, (value: unknown) => boolean>> = {
  text: isText,
  number: isNumber,
  date: matching(DATE),
  time: matching(TIME),
  datetime: matching(DATETIME),
  duration: isNumber,
  list: arrayOf(isScalar),
  estimate: isScalar,
  forecast: arrayOf(isScalar),
};

function isProbability(value: unknown): value is number {
  return isNumber(value) && value >= 0 && value <= 1;
}

/** Reads one answer of an extractions result as the field's kind. */
export function readField(field: Pick<ExtractionField, "type">, answer: ExtractionsResult["answers"][string] | undefined): FieldReading {
  if (answer === undefined || answer === null) {
    return { status: "invalid", reason: "no answer for the field" };
  }
  const wire = answer as { readonly type: string } & Record<string, unknown>;
  if (wire.type !== field.type) {
    return { status: "invalid", reason: `a ${String(wire.type)} answer to a ${field.type} field` };
  }
  const value = wire["value"];
  if (value === undefined || (value !== null && !VALUE_CHECKS[field.type](value))) {
    return { status: "invalid", reason: `value ${JSON.stringify(value)} is not a ${field.type}` };
  }
  for (const name of ["confidence", "p_null"]) {
    if (wire[name] !== undefined && !isProbability(wire[name])) {
      return { status: "invalid", reason: `${name} ${String(wire[name])} is not between 0 and 1` };
    }
  }
  return {
    status: "ok",
    kind: field.type,
    value: value as FieldValue,
    confidence: (wire["confidence"] as number | undefined) ?? null,
    pNull: (wire["p_null"] as number | undefined) ?? null,
  };
}

/** Every field of `fields` read from `result`, by name. */
export function readExtractions(fields: readonly ExtractionField[], result: ExtractionsResult): Record<string, FieldReading> {
  return Object.fromEntries(fields.map((field) => [field.name, readField(field, result.answers[field.name])]));
}
