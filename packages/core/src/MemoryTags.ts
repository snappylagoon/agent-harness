import { urlPath } from "./Base";

export const MAX_TAG_LENGTH = 64;
export const MAX_TAGS = 12;
export const MAX_MODEL_TAGS = 5;
export const REPO_PREFIX = "repo:";
export const TAG_PATTERN = /^[a-z0-9][a-z0-9._:/-]*$/;

function compare(a: string, b: string): number {
  if (a < b) {
    return -1;
  }
  return a > b ? 1 : 0;
}

export function normalTag(tag: string): string | null {
  const value = tag.trim().toLowerCase();
  if (!value || value.length > MAX_TAG_LENGTH || !TAG_PATTERN.test(value)) {
    return null;
  }
  return value;
}

export function normalTags(tags: Iterable<string>, limit: number = MAX_TAGS): string[] {
  const found = new Set<string>();
  for (const tag of tags) {
    const value = normalTag(tag);
    if (value !== null) {
      found.add(value);
    }
  }
  const kept = [...found]
    .sort((a, b) => {
      const rank = Number(!a.startsWith(REPO_PREFIX)) - Number(!b.startsWith(REPO_PREFIX));
      return rank !== 0 ? rank : compare(a, b);
    })
    .slice(0, limit);
  return kept.sort(compare);
}

export function checkedTags(tags: Iterable<string>): string[] {
  const values: string[] = [];
  for (const tag of tags) {
    const value = normalTag(tag);
    if (value === null) {
      throw new Error(
        `'${tag}' is not a tag: at most ${MAX_TAG_LENGTH} characters, a letter or digit first, then letters, digits and . _ : / -`,
      );
    }
    values.push(value);
  }
  const unique = [...new Set(values)].sort(compare);
  if (unique.length > MAX_TAGS) {
    throw new Error(`a memory has at most ${MAX_TAGS} tags`);
  }
  return unique;
}

export function modelTags(tags: Iterable<string>): string[] {
  const proposed = [...tags].filter((tag) => !tag.trim().toLowerCase().startsWith(REPO_PREFIX));
  return normalTags(proposed, MAX_MODEL_TAGS);
}

export function mergedTags(...groups: Iterable<string>[]): string[] {
  return normalTags(groups.flatMap((group) => [...group]));
}

export function repoTag(url: string): string | null {
  const text = url.trim();
  let path: string;
  if (!text.includes("://") && text.includes(":") && (text.split(":", 1)[0] ?? "").includes("@")) {
    path = text.slice(text.indexOf(":") + 1);
  } else {
    path = urlPath(text);
  }
  const parts = path.split("/").filter((part) => part !== "");
  if (parts.length < 2) {
    return null;
  }
  const owner = parts[parts.length - 2] ?? "";
  const last = parts[parts.length - 1] ?? "";
  const name = last.endsWith(".git") ? last.slice(0, -4) : last;
  return normalTag(`${REPO_PREFIX}${owner}/${name}`);
}

export function tagsMatch(tags: Iterable<string>, wanted: Iterable<string>, mode: string = "any"): boolean {
  const asked = new Set(wanted);
  if (asked.size === 0) {
    return true;
  }
  const held = new Set(tags);
  if (mode === "all") {
    return [...asked].every((tag) => held.has(tag));
  }
  return [...asked].some((tag) => held.has(tag));
}
