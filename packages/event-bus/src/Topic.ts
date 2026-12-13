/** A list of patterns. An event matches when any pattern matches; an empty filter matches nothing. */
export type TopicFilter = string[];

/**
 * Matches a dotted event type against a pattern, segment by segment.
 * `*` matches exactly one segment. `**` is only meaningful as the last segment and matches one or more segments.
 * So `session.**` matches `session.created` and `session.turn.ended` but not `session`; a lone `**` matches every type.
 * Any other segment matches itself exactly.
 */
export function matchTopic(pattern: string, type: string): boolean {
  const patternParts = pattern.split(".");
  const typeParts = type.split(".");
  for (let i = 0; i < patternParts.length; i += 1) {
    const part = patternParts[i];
    if (part === "**") {
      return i === patternParts.length - 1 && typeParts.length > i;
    }
    if (i >= typeParts.length) {
      return false;
    }
    if (part !== "*" && part !== typeParts[i]) {
      return false;
    }
  }
  return patternParts.length === typeParts.length;
}

export function matchesAny(filter: TopicFilter, type: string): boolean {
  return filter.some((pattern) => matchTopic(pattern, type));
}
