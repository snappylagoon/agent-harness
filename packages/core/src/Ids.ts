/**
 * Ids as a dependency, like the `Clock`, so a test can name what a run produces.
 *
 * `core/` owns the factory because `AiClient` stamps the first ids: every message it generates, and the user message it
 * builds for `text()`.
 */

/** Returns a fresh id on every call: never empty, never repeated within a process. */
export type IdFactory = () => string;

/** A random id: a dashed UUID4, the one shape every record and message id has. */
export function newId(): string {
  return crypto.randomUUID();
}

/** A short random id: the first `length` hex characters of a UUID4 (at most 32), for names a person reads. */
export function newShortId(length: number): string {
  return newId().replaceAll("-", "").slice(0, length);
}

/** `prefix-1`, `prefix-2`, ...: deterministic ids for tests and golden streams. */
export function countingIds(prefix = "id"): IdFactory {
  let counter = 0;
  return (): string => {
    counter += 1;
    return `${prefix}-${counter}`;
  };
}

/** The session id a conversation id names: a session's id (a dashed UUID) with its dashes put back; any other id as it is. */
export function sessionIdOfConversation(conversationId: string): string {
  const hex = /^([0-9a-f]{8})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{4})([0-9a-f]{12})$/.exec(conversationId);
  return hex === null ? conversationId : hex.slice(1).join("-");
}
