import type { LanguageSupport } from "@codemirror/language";

import { LanguageId } from "./Registry";

export const LONG_LINE_LIMIT = 100000;

export function hasLongLine(content: string): boolean {
  if (content.length <= LONG_LINE_LIMIT) return false;
  let start = 0;
  while (start < content.length) {
    const end = content.indexOf("\n", start);
    const stop = end === -1 ? content.length : end;
    if (stop - start > LONG_LINE_LIMIT) return true;
    start = stop + 1;
  }
  return false;
}

export type LanguageLoader = () => Promise<LanguageSupport | null>;

const LOADERS: Readonly<Record<LanguageId, LanguageLoader>> = {
  [LanguageId.Javascript]: async () => (await import("@codemirror/lang-javascript")).javascript(),
  [LanguageId.Typescript]: async () => (await import("@codemirror/lang-javascript")).javascript({ typescript: true }),
  [LanguageId.Jsx]: async () => (await import("@codemirror/lang-javascript")).javascript({ jsx: true }),
  [LanguageId.Tsx]: async () => (await import("@codemirror/lang-javascript")).javascript({ typescript: true, jsx: true }),
  [LanguageId.Json]: async () => (await import("@codemirror/lang-json")).json(),
  [LanguageId.Css]: async () => (await import("@codemirror/lang-css")).css(),
  [LanguageId.Html]: async () => (await import("@codemirror/lang-html")).html(),
  [LanguageId.Markdown]: async () => (await import("@codemirror/lang-markdown")).markdown(),
  [LanguageId.Python]: async () => (await import("@codemirror/lang-python")).python(),
  [LanguageId.Rust]: async () => (await import("@codemirror/lang-rust")).rust(),
  [LanguageId.Yaml]: async () => (await import("@codemirror/lang-yaml")).yaml(),
  [LanguageId.Plain]: async () => null,
};

export function languageLoader(id: LanguageId): LanguageLoader {
  return LOADERS[id];
}
