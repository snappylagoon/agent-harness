
const SAFE = /^[A-Za-z_./][A-Za-z0-9_ ./-]*$/;
const scalar = (value: unknown): string => {
  if (typeof value === "string") {
    return SAFE.test(value) && !/^(true|false|null|yes|no|on|off|y|n|\.inf|\.nan)$/i.test(value) && !value.endsWith(" ") ? value : JSON.stringify(value);
  }
  return value === null || value === undefined ? "null" : String(value);
};

const isMap = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null && !Array.isArray(value);

function lines(value: unknown, indent: string): string[] {
  if (Array.isArray(value)) {
    return value.flatMap((one) => {
      if (isMap(one) && Object.keys(one).length > 0) {
        return [`${indent}-`, ...lines(one, `${indent}  `)];
      }
      return [`${indent}- ${isMap(one) || Array.isArray(one) ? JSON.stringify(one) : scalar(one)}`];
    });
  }
  if (isMap(value)) {
    return Object.entries(value).flatMap(([key, one]) => {
      const name = scalar(key);
      if (isMap(one) && Object.keys(one).length > 0) {
        return [`${indent}${name}:`, ...lines(one, `${indent}  `)];
      }
      if (Array.isArray(one) && one.length > 0) {
        return [`${indent}${name}:`, ...lines(one, `${indent}  `)];
      }
      return [`${indent}${name}: ${isMap(one) ? "{}" : Array.isArray(one) ? "[]" : scalar(one)}`];
    });
  }
  return [`${indent}${scalar(value)}`];
}

export const toPreviewYaml = (value: Record<string, unknown>): string => Object.keys(value).length === 0 ? "{}" : lines(value, "").join("\n");
