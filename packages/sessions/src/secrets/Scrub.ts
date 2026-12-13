import type { ISecretRedactor } from "./SecretStore";

/** `value` with every string in it (at any depth, object keys excepted) passed through `redactor.scrub`. A value with no secret in it comes back as the same object. */
export function scrubDeep<T>(value: T, redactor: ISecretRedactor): T {
  if (typeof value === "string") {
    return redactor.scrub(value) as T;
  }
  if (Array.isArray(value)) {
    let changed = false;
    const items = value.map((item) => {
      const next = scrubDeep(item, redactor);
      changed ||= next !== item;
      return next;
    });
    return (changed ? items : value) as T;
  }
  if (typeof value === "object" && value !== null && Object.getPrototypeOf(value) === Object.prototype) {
    let changed = false;
    const entries = Object.entries(value).map(([key, item]) => {
      const next = scrubDeep(item, redactor);
      changed ||= next !== item;
      return [key, next] as const;
    });
    return (changed ? Object.fromEntries(entries) : value) as T;
  }
  return value;
}
