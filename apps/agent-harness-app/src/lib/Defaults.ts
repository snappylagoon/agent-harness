
export type Shown<T> = {
  readonly value: T;
  readonly isDefault: boolean;
};

const unset = (stored: unknown): boolean => stored === undefined || stored === null || stored === "";

export function shownValue<T>(stored: T | null | undefined | "", fallback: T): Shown<T> {
  return unset(stored) ? { value: fallback, isDefault: true } : { value: stored as T, isDefault: stored === fallback };
}

export const withDefaultText = (name: string): string => `${name} (default)`;
