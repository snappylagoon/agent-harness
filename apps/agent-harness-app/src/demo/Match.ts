import { fail } from "@agent-harness/client-sdk/testing";
import { SearchMode } from "../lib/Wire";

// The five search modes over plain text, for the demo history and memory search. `keyword` needs every word as written; `hybrid` and
// `semantic` also accept a word that shares its first four letters (a stand-in for meaning: no model runs here); `grep` is a regex;
// `glob` matches a path. Each returns a relevance in 0..1, or null for no match.

export type Query = { readonly mode: string; readonly text?: string | undefined; readonly pattern?: string | undefined; readonly glob?: string | undefined };

const words = (text: string): string[] => text.toLowerCase().split(/[^\p{L}\p{N}]+/u).filter((word) => word !== "");

const escapeRegExp = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

export function globToRegExp(glob: string): RegExp {
  const source = glob
    .split("**")
    .map((part) => escapeRegExp(part).replace(/\\\*/g, "[^/]*").replace(/\\\?/g, "[^/]"))
    .join(".*");
  return new RegExp(`^${source}$`);
}

/** Compile what a query needs once, so a bad pattern is an error of the call and not of each document. */
export function compile(query: Query): (text: string, path: string) => number | null {
  if (query.mode === SearchMode.grep) {
    if (query.pattern === undefined || query.pattern === "") {
      throw fail("invalid_input", "grep needs a pattern");
    }
    let regex: RegExp;
    try {
      regex = new RegExp(query.pattern, "i");
    } catch {
      throw fail("bad_pattern", `Not a regular expression: ${query.pattern}`);
    }
    return (text) => (regex.test(text) ? 1 : null);
  }
  if (query.mode === SearchMode.glob) {
    if (query.glob === undefined || query.glob === "") {
      throw fail("invalid_input", "glob needs a glob");
    }
    const regex = globToRegExp(query.glob);
    return (_text, path) => (regex.test(path) ? 1 : null);
  }
  const wanted = words(query.text ?? "");
  if (wanted.length === 0) {
    throw fail("invalid_input", `${query.mode} needs a query`);
  }
  const fuzzy = query.mode !== SearchMode.keyword;
  return (text) => {
    const have = words(text);
    const found = wanted.filter((word) => have.some((candidate) => candidate === word || (fuzzy && word.length >= 4 && candidate.slice(0, 4) === word.slice(0, 4))));
    const needed = fuzzy ? 1 : wanted.length;
    return found.length >= needed ? found.length / wanted.length : null;
  };
}

/** About 160 characters of `text` around the first place the query shows. */
export function snippet(text: string, query: Query): string {
  const probe = query.mode === SearchMode.grep ? query.pattern : words(query.text ?? "")[0];
  let at = 0;
  if (probe !== undefined && probe !== "") {
    try {
      at = Math.max(0, text.search(new RegExp(query.mode === SearchMode.grep ? probe : escapeRegExp(probe), "i")) - 40);
    } catch {
      at = 0;
    }
  }
  const piece = text.slice(at, at + 160);
  return `${at > 0 ? "..." : ""}${piece}${at + 160 < text.length ? "..." : ""}`;
}
