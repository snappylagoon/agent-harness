// What a control that has a default shows. The stored value keeps its meaning (unset, null or "" still says "use the default"); only the display
// changes: the control names the option in effect, and says it is the default.

export type Shown<T> = {
  /** The value in effect: the stored one, else the default one. */
  readonly value: T;
  /** Whether that value is the default: nothing is stored, or what is stored equals the default. */
  readonly isDefault: boolean;
};

const unset = (stored: unknown): boolean => stored === undefined || stored === null || stored === "";

/** The value a control shows for a `stored` value over its `fallback` (the default), and whether it is the default one. */
export function shownValue<T>(stored: T | null | undefined | "", fallback: T): Shown<T> {
  return unset(stored) ? { value: fallback, isDefault: true } : { value: stored as T, isDefault: stored === fallback };
}

/** The name of a default option for a plain-text place (a native `<option>`, a placeholder): the name, then the muted-text mark as plain text. */
export const withDefaultText = (name: string): string => `${name} (default)`;
