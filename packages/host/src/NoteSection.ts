export type NoteSection = {
  /** Top-level keys of the system reminder. */
  readonly fields: Readonly<Record<string, unknown>>;
  /** Keys sent on every message, changed or not. */
  readonly always?: readonly string[];
  /** Keys left out until a value of theirs has been replaced. */
  readonly idle?: readonly string[];
};
