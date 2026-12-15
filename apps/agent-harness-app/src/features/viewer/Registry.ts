// The viewer registry: a path resolves to the viewer that shows it and the language it is highlighted as. Pure, no I/O.
// Only the Text viewer exists now; Markdown, Image and Pdf are added to `ViewerKind` here and nowhere else, so callers do not change.

export const ViewerKind = { Text: "text" } as const;
export type ViewerKind = (typeof ViewerKind)[keyof typeof ViewerKind];

export const LanguageId = {
  Javascript: "javascript",
  Typescript: "typescript",
  Jsx: "jsx",
  Tsx: "tsx",
  Json: "json",
  Css: "css",
  Html: "html",
  Markdown: "markdown",
  Python: "python",
  Rust: "rust",
  Yaml: "yaml",
  Plain: "plain",
} as const;
export type LanguageId = (typeof LanguageId)[keyof typeof LanguageId];

export type ViewerResolution = { readonly kind: ViewerKind; readonly language: LanguageId };

/** Whole lower-cased base names with a fixed language. */
const NAMES: Readonly<Record<string, LanguageId>> = {
  dockerfile: LanguageId.Plain,
  makefile: LanguageId.Plain,
  ".gitignore": LanguageId.Plain,
  ".gitattributes": LanguageId.Plain,
  ".dockerignore": LanguageId.Plain,
  ".npmrc": LanguageId.Plain,
  ".editorconfig": LanguageId.Plain,
  ".env": LanguageId.Plain,
};

/** Name prefixes with a fixed language (`.env.local`). */
const NAME_PREFIXES: readonly (readonly [string, LanguageId])[] = [[".env.", LanguageId.Plain]];

/** Lower-cased extensions (no dot). */
const EXTENSIONS: Readonly<Record<string, LanguageId>> = {
  js: LanguageId.Javascript,
  mjs: LanguageId.Javascript,
  cjs: LanguageId.Javascript,
  ts: LanguageId.Typescript,
  mts: LanguageId.Typescript,
  cts: LanguageId.Typescript,
  jsx: LanguageId.Jsx,
  tsx: LanguageId.Tsx,
  json: LanguageId.Json,
  jsonc: LanguageId.Json,
  css: LanguageId.Css,
  html: LanguageId.Html,
  htm: LanguageId.Html,
  md: LanguageId.Markdown,
  markdown: LanguageId.Markdown,
  py: LanguageId.Python,
  rs: LanguageId.Rust,
  yml: LanguageId.Yaml,
  yaml: LanguageId.Yaml,
};

const has = (table: Readonly<Record<string, LanguageId>>, key: string): boolean => Object.prototype.hasOwnProperty.call(table, key);

export function resolveViewer(path: string): ViewerResolution {
  const name = (path.split(/[\\/]/).pop() ?? "").toLowerCase();
  const text = (language: LanguageId): ViewerResolution => ({ kind: ViewerKind.Text, language });
  if (has(NAMES, name)) return text(NAMES[name]!);
  const prefixed = NAME_PREFIXES.find(([prefix]) => name.startsWith(prefix));
  if (prefixed) return text(prefixed[1]);
  const dot = name.lastIndexOf(".");
  const extension = dot > 0 ? name.slice(dot + 1) : "";
  return text(has(EXTENSIONS, extension) ? EXTENSIONS[extension]! : LanguageId.Plain);
}
