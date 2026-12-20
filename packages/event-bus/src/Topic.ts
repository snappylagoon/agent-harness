export type TopicFilter = string[];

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
