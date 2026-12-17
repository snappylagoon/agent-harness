// The pills. The attachment pills: each token `[Image #N]` of the document is drawn as a rounded grey chip with a small image icon and the text "Image #N". The token stays
// plain text in the document (copy, drafts and the sent message carry it); the chip replaces it on screen, and the caret, Backspace and Delete treat it as one unit.
import { Facet, RangeSetBuilder } from "@codemirror/state";
import { Decoration, EditorView, MatchDecorator, ViewPlugin, WidgetType } from "@codemirror/view";
import type { DecorationSet, ViewUpdate } from "@codemirror/view";

import { tokenPattern } from "./AttachmentTokens";
import { CatalogueStatus, Candidate, PillIcon, PillKind, REFERENCE_KINDS, ReferenceState, referenceState, resolveKind, scanReferences } from "./ReferenceTokens";
import type { ReferenceCatalogue } from "./ReferenceTokens";

/** How many attachments the row holds. A token above it has nothing to stand for and stays plain text. */
export const attachmentCount = Facet.define<number, number>({ combine: (values) => values.reduce((most, value) => Math.max(most, value), 0) });

const SVG = "http://www.w3.org/2000/svg";

type Shape = readonly [tag: string, attributes: Readonly<Record<string, string>>];

/** A 12px outline icon of 24x24 shapes, built with createElementNS (no innerHTML). */
function svgIcon(shapes: readonly Shape[]): SVGElement {
  const svg = document.createElementNS(SVG, "svg");
  for (const [name, value] of Object.entries({ viewBox: "0 0 24 24", width: "12", height: "12", fill: "none", stroke: "currentColor", "stroke-width": "2", "stroke-linecap": "round", "stroke-linejoin": "round", "aria-hidden": "true" })) svg.setAttribute(name, value);
  for (const [tag, attributes] of shapes) {
    const shape = document.createElementNS(SVG, tag);
    for (const [name, value] of Object.entries(attributes)) shape.setAttribute(name, value);
    svg.append(shape);
  }
  return svg;
}

const ICONS: Readonly<Record<PillIcon | "image", readonly Shape[]>> = {
  image: [["rect", { x: "3", y: "3", width: "18", height: "18", rx: "2" }], ["circle", { cx: "9", cy: "9", r: "2" }], ["path", { d: "m21 15-3.1-3.1a2 2 0 0 0-2.8 0L6 21" }]],
  [PillIcon.Skill]: [["path", { d: "M12 3l1.9 5.1L19 10l-5.1 1.9L12 17l-1.9-5.1L5 10l5.1-1.9z" }]],
  [PillIcon.File]: [["path", { d: "M14 2H6a2 2 0 0 0-2 2v16a2 2 0 0 0 2 2h12a2 2 0 0 0 2-2V8z" }], ["path", { d: "M14 2v6h6" }]],
  [PillIcon.Folder]: [["path", { d: "M20 20a2 2 0 0 0 2-2V8a2 2 0 0 0-2-2h-7.9a2 2 0 0 1-1.7-.9l-.8-1.2A2 2 0 0 0 7.9 3H4a2 2 0 0 0-2 2v13a2 2 0 0 0 2 2z" }]],
};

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
    pill.append(svgIcon(ICONS.image), label);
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

// ---- The reference pills: `$skill`, `@file`, `@folder` -------------------------------------------------------------------------------------------------

/** What the editor knows to validate the tokens against (a host feeds it with `referenceCatalogue.of(...)`). Last value wins; until a host gives one it is `loading`: no pill. */
export const referenceCatalogue = Facet.define<ReferenceCatalogue, ReferenceCatalogue>({ combine: (values) => values.at(-1) ?? { status: CatalogueStatus.Loading } });

class ReferenceWidget extends WidgetType {
  constructor(
    readonly kind: PillKind,
    readonly id: string,
    readonly label: string,
    readonly state: ReferenceState,
  ) {
    super();
  }

  override eq(other: ReferenceWidget): boolean {
    return other.kind === this.kind && other.id === this.id && other.label === this.label && other.state === this.state;
  }

  override toDOM(): HTMLElement {
    const row = REFERENCE_KINDS[this.kind];
    const unavailable = this.state === ReferenceState.Unavailable;
    const pill = document.createElement("span");
    pill.className = "cm-reference-pill";
    pill.dataset["slot"] = "reference-pill";
    pill.dataset["kind"] = this.kind;
    pill.dataset["state"] = this.state;
    pill.setAttribute("role", "img");
    pill.setAttribute("aria-label", `${row.prefix}: ${this.label}${unavailable ? " (unavailable)" : ""}`);
    const icon = svgIcon(ICONS[row.icon]);
    icon.style.color = `var(${row.colorToken})`;
    const label = document.createElement("span");
    label.textContent = this.label;
    pill.append(icon, label);
    return pill;
  }
}

const referenceTheme = EditorView.baseTheme({
  ".cm-reference-pill": {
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
  ".cm-reference-pill svg": { flex: "none" },
  '.cm-reference-pill[data-state="unavailable"]': { opacity: "0.5" },
});

type Drawn = { readonly kind: PillKind; readonly state: ReferenceState };

/** The decorations of the tokens of a document for a catalogue, and what was drawn (the next build passes it as the previous state of each token). */
function buildDecorations(doc: string, catalogue: ReferenceCatalogue, previous: ReadonlyMap<string, Drawn>): { readonly decorations: DecorationSet; readonly drawn: Map<string, Drawn> } {
  const builder = new RangeSetBuilder<Decoration>();
  const drawn = new Map<string, Drawn>();
  for (const token of scanReferences(doc)) {
    const key = `${token.sigil}${token.id}`;
    const before = previous.get(key);
    const state = referenceState(token, catalogue, before?.state ?? null);
    if (state === ReferenceState.Text) continue;
    const kind = (catalogue.status === CatalogueStatus.Ready ? resolveKind(token, catalogue) : null) ?? before?.kind ?? (token.candidate === Candidate.Skill ? PillKind.Skill : PillKind.File);
    drawn.set(key, { kind, state });
    builder.add(token.from, token.to, Decoration.replace({ widget: new ReferenceWidget(kind, token.id, REFERENCE_KINDS[kind].label(token.id), state) }));
  }
  return { decorations: builder.finish(), drawn };
}

const referencePlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    private drawn: Map<string, Drawn>;
    /** A change came while an IME composed: the rebuild waits for its end, the decorations are only moved with the text. */
    private stale = false;

    constructor(view: EditorView) {
      ({ decorations: this.decorations, drawn: this.drawn } = buildDecorations(view.state.doc.toString(), view.state.facet(referenceCatalogue), new Map()));
    }

    update(update: ViewUpdate): void {
      const changed = update.docChanged || update.startState.facet(referenceCatalogue) !== update.state.facet(referenceCatalogue);
      if (update.view.composing) {
        if (update.docChanged) this.decorations = this.decorations.map(update.changes);
        this.stale ||= changed;
        return;
      }
      if (!changed && !this.stale) return;
      this.stale = false;
      ({ decorations: this.decorations, drawn: this.drawn } = buildDecorations(update.state.doc.toString(), update.state.facet(referenceCatalogue), this.drawn));
    }
  },
  { decorations: (instance) => instance.decorations, provide: (self) => EditorView.atomicRanges.of((view) => view.plugin(self)?.decorations ?? Decoration.none) },
);

/** The reference pills extension; give the validity with `referenceCatalogue.of(catalogue)`. Without a ready catalogue no token is a pill. */
export const referencePills = [referenceTheme, referencePlugin];

export type DrawnPill = { readonly kind: PillKind; readonly id: string; readonly label: string; readonly state: ReferenceState; readonly from: number; readonly to: number };

/** The tokens drawn as a pill (valid or unavailable) now, in order, UTF-16 offsets; optionally of one kind. */
export function drawnPills(view: EditorView, kind?: PillKind): readonly DrawnPill[] {
  const found: DrawnPill[] = [];
  view.plugin(referencePlugin)?.decorations.between(0, view.state.doc.length, (from, to, value) => {
    const widget = value.spec.widget as ReferenceWidget;
    if (kind === undefined || widget.kind === kind) found.push({ kind: widget.kind, id: widget.id, label: widget.label, state: widget.state, from, to });
  });
  return found;
}

/** Remove the pill exactly at the range with one space next to it (the one after, else the one before), as an edit of the person: undo brings it back. Nothing else is touched. */
export function removeDrawnPill(view: EditorView, range: { readonly from: number; readonly to: number }): void {
  if (!drawnPills(view).some((pill) => pill.from === range.from && pill.to === range.to)) return;
  const doc = view.state.doc;
  const after = range.to < doc.length && doc.sliceString(range.to, range.to + 1) === " ";
  const before = !after && range.from > 0 && doc.sliceString(range.from - 1, range.from) === " ";
  const from = before ? range.from - 1 : range.from;
  const to = after ? range.to + 1 : range.to;
  view.dispatch({ changes: { from, to }, selection: { anchor: from }, userEvent: "delete" });
}
