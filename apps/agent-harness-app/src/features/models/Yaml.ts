// A row as YAML, for the escape hatch of the editor (typed modalities and `overrides` are written there). Read-only text: what is changed is sent as a JSON patch,
// and JSON is YAML. Only what the catalogue holds: maps, lists, text, numbers, booleans.

const SAFE = /^[A-Za-z0-9_./-][A-Za-z0-9_ ./-]*$/;
const scalar = (value: unknown): string => {
  if (typeof value === "string") {
    return SAFE.test(value) && !/^(true|false|null|yes|no|[-\d.]+)$/i.test(value) && !value.endsWith(" ") ? value : JSON.stringify(value);
  }
  return value === null || value === undefined ? "null" : String(value);
};

const isMap = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function lines(value: unknown, indent: string): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((one) => {
      if (isMap(one) || Array.isArray(one)) {
        const [first = "", ...rest] = lines(one, `${indent}  `);
        return [`${indent}- ${first.trimStart()}`, ...rest];
      }
      return [`${indent}- ${scalar(one)}`];
    });
  }
  if (isMap(value)) {
    return Object.entries(value).flatMap(([key, one]) => {
      if (isMap(one) && Object.keys(one).length > 0) {
        return [`${indent}${key}:`, ...lines(one, `${indent}  `)];
      }
      if (Array.isArray(one) && one.length > 0) {
        return [`${indent}${key}:`, ...lines(one, `${indent}  `)];
      }
      return [`${indent}${key}: ${isMap(one) ? "{}" : Array.isArray(one) ? "[]" : scalar(one)}`];
    });
  }
  return [`${indent}${scalar(value)}`];
}

export const toYaml = (value: Record<string, unknown>): string => lines(value, "").join("\n");
