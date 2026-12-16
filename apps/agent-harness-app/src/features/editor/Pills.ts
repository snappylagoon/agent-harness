// The attachment pills: each token `[Image #N]` of the document is drawn as a rounded grey chip with a small image icon and the text "Image #N". The token stays
// plain text in the document (copy, drafts and the sent message carry it); the chip replaces it on screen, and the caret, Backspace and Delete treat it as one unit.
import { Facet } from "@codemirror/state";
import { Decoration, EditorView, MatchDecorator, ViewPlugin, WidgetType } from "@codemirror/view";
import type { DecorationSet, ViewUpdate } from "@codemirror/view";

import { tokenPattern } from "./AttachmentTokens";

/** How many attachments the row holds. A token above it has nothing to stand for and stays plain text. */
export const attachmentCount = Facet.define<number, number>({ combine: (values) => values.reduce((most, value) => Math.max(most, value), 0) });

const SVG = "http://www.w3.org/2000/svg";

function icon(): SVGElement {
  const svg = document.createElementNS(SVG, "svg");
  for (const [name, value] of Object.entries({ viewBox: "0 0 24 24", width: "12", height: "12", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) svg.setAttribute(name, value);
  const frame = document.createElementNS(SVG, "rect");
  for (const [name, value] of Object.entries({ x: "3", y: "3", width: "18", height: "18", rx: "2" })) frame.setAttribute(name, value);
  const sun = document.createElementNS(SVG, "circle");
  for (const [name, value] of Object.entries({ cx: "9", cy: "9", r: "2" })) sun.setAttribute(name, value);
  const hill = document.createElementNS(SVG, "path");
  hill.setAttribute("d", "m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21");
  svg.append(frame, sun, hill);
  return svg;
}

class PillWidget extends WidgetType {
  constructor(readonly number: number) {
    super();
  }

  override eq(other: PillWidget): boolean {
    return other.number === this.number;
  }

  override toDOM(): HTMLElement {
    const pill = document.createElement("span");
    pill.className = "cm-attachment-pill";
    pill.dataset["slot"] = "attachment-pill";
    pill.setAttribute("role", "img");
    pill.setAttribute("aria-label", `Image #${this.number}`);
    const label = document.createElement("span");
    label.textContent = `Image #${this.number}`;
    pill.append(icon(), label);
    return pill;
  }
}

const theme = EditorView.baseTheme({
  ".cm-attachment-pill": {
    display: "inline-flex",
    alignItems: "center",
    gap: "4px",
    height: "20px",
    padding: "0 8px",
    margin: "0 1px",
    verticalAlign: "middle",
    borderRadius: "9999px",
    backgroundColor: "var(--muted)",
    color: "var(--foreground)",
    fontSize: "12px",
    lineHeight: "20px",
    userSelect: "none",
    whiteSpace: "nowrap",
  },
  ".cm-attachment-pill svg": { flex: "none", color: "var(--muted-foreground)" },
});

const plugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    private readonly matcher = new MatchDecorator({
      regexp: tokenPattern(),
      decoration: (match, view) => (Number(match[1]) <= view.state.facet(attachmentCount) ? Decoration.replace({ widget: new PillWidget(Number(match[1])) }) : null),
    });

    constructor(view: EditorView) {
      this.decorations = this.matcher.createDeco(view);
    }

    update(update: ViewUpdate): void {
      this.decorations = update.startState.facet(attachmentCount) === update.state.facet(attachmentCount) ? this.matcher.updateDeco(update, this.decorations) : this.matcher.createDeco(update.view);
    }
  },
  { decorations: (instance) => instance.decorations, provide: (self) => EditorView.atomicRanges.of((view) => view.plugin(self)?.decorations ?? Decoration.none) },
);

/** The pills extension; give the host's attachment count with `attachmentCount.of(n)`. */
export const attachmentPills = [theme, plugin];
