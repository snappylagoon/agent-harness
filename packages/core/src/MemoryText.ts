/**
 * A statement as facts are compared to say "the same": lower case, one space between words. The journal keeps one fact a
 * statement in a session, a turn keeps none it was given, a search shows one hit a statement, a tombstone hashes it, and the
 * extractor drops what it was already told: one key for all of them, so none disagrees. Punctuation is kept: a statement
 * that differs by it is another statement (changing that would change the stored tombstone hashes).
 */
export function normalStatement(statement: string): string {
  return statement
    .toLowerCase()
    .split(/\s+/)
    .filter((word) => word !== "")
    .join(" ");
}
