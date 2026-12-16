// The colours of every CodeMirror editor of the app, from the app's CSS variables (light and dark follow the theme). The viewer and the editor core share them.
import { HighlightStyle } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { tags } from "@lezer/highlight";

/** Text, selection and panel colours; no size, no font, no gutter: each host adds its own. */
export const colorTheme = EditorView.theme({
  "&": { color: "var(--foreground)" },
  ".cm-selectionBackground, &.cm-focused > .cm-scroller > .cm-selectionLayer .cm-selectionBackground": {
    backgroundColor: "color-mix(in oklab, var(--primary) 30%, transparent)",
  },
  ".cm-panels": { backgroundColor: "var(--popover)", color: "var(--popover-foreground)", borderColor: "var(--border)" },
});

export const highlight = HighlightStyle.define([
  { tag: tags.keyword, color: "var(--chart-1)" },
  { tag: [tags.string, tags.special(tags.string)], color: "var(--chart-2)" },
  { tag: [tags.number, tags.bool, tags.null], color: "var(--chart-3)" },
  { tag: tags.comment, color: "var(--muted-foreground)", fontStyle: "italic" },
  { tag: [tags.function(tags.variableName), tags.propertyName], color: "var(--chart-4)" },
  { tag: [tags.typeName, tags.className], color: "var(--chart-5)" },
  { tag: tags.heading, fontWeight: "bold" },
]);
