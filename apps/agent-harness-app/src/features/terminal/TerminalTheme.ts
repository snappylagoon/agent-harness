import type { ITheme } from "@xterm/xterm";

/** The color tokens of the code block theme (`codemirror-theme-ayu`, `colors/light.js` and `colors/dark.js`), under the package's names. The package does not export them, so they are copied; `TerminalTheme.test.ts` compares them. */
export const AYU_TOKENS = {
  light: {
    editor: { foreground: "#5c6166", caret: "#ffaa33", background: "#fcfcfc", gutterForeground: "#8a919966", gutterHighlight: "#8a9199cc", selection: "#5696d61a", selectionActive: "#036dd626" },
    syntax: { comment: "#787b8099", string: "#86b300", regexp: "#4cbf99", accent: "#ffaa33", constant: "#a37acc", markup: "#f07171", func: "#f2ae49", entity: "#22a4e6", tag: "#55b4d4", invalid: "#e65050" },
  },
  dark: {
    editor: { foreground: "#bfbdb6", caret: "#e6b450", background: "#10141c", gutterForeground: "#6c738099", gutterHighlight: "#6c7380e6", selection: "#80b5ff26", selectionActive: "#3388ff40" },
    syntax: { comment: "#acb6bf8c", string: "#aad94c", regexp: "#95e6cb", accent: "#e6b450", constant: "#d2a6ff", markup: "#f07178", func: "#ffb454", entity: "#59c2ff", tag: "#39bae6", invalid: "#d95757" },
  },
} as const;

type AyuTokens = (typeof AYU_TOKENS)[keyof typeof AYU_TOKENS];

/** The code blocks have no ANSI palette: each of the 16 colors takes the token nearest to it. `black` and `white` depend on the mode. */
const terminalTheme = ({ editor, syntax }: AyuTokens, black: string, white: string): ITheme => ({
  foreground: editor.foreground,
  cursor: editor.caret,
  cursorAccent: editor.background,
  selectionBackground: editor.selectionActive,
  selectionInactiveBackground: editor.selection,
  black,
  red: syntax.invalid,
  green: syntax.string,
  yellow: syntax.func,
  blue: syntax.entity,
  magenta: syntax.constant,
  cyan: syntax.tag,
  white,
  brightBlack: syntax.comment,
  brightRed: syntax.markup,
  brightGreen: syntax.string,
  brightYellow: syntax.accent,
  brightBlue: syntax.entity,
  brightMagenta: syntax.constant,
  brightCyan: syntax.regexp,
  brightWhite: white,
});

const { light, dark } = AYU_TOKENS;

export const TERMINAL_THEMES = {
  light: terminalTheme(light, light.editor.foreground, light.editor.gutterHighlight),
  dark: terminalTheme(dark, dark.editor.gutterForeground, dark.editor.foreground),
} as const;
