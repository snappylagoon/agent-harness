import { Facet, RangeSetBuilder } from "@codemirror/state";
import { Decoration, EditorView, MatchDecorator, ViewPlugin, WidgetType } from "@codemirror/view";
import type { DecorationSet, ViewUpdate } from "@codemirror/view";

import { PathKind, fileIconName } from "../kinds/KindIconNames";
import { AttachmentTokenKind, parseAttachmentMatch, tokenPattern } from "./AttachmentTokens";
import { IMAGE_SHAPES, KIND_SHAPES } from "./PillIcons";
import type { Shape } from "./PillIcons";
import { CatalogueStatus, Candidate, PillKind, REFERENCE_KINDS, ReferenceState, referenceState, resolveKind, scanReferences } from "./ReferenceTokens";
import type { ReferenceCatalogue } from "./ReferenceTokens";

export type AttachmentPillItem = { readonly id?: string; readonly name: string; readonly mediaType?: string };

export const attachmentCount = Facet.define<number, number>({ combine: (values) => values.reduce((most, value) => Math.max(most, value), 0) });
export const attachmentItems = Facet.define<readonly AttachmentPillItem[], readonly AttachmentPillItem[]>({ combine: (values) => values.at(-1) ?? [] });

const SVG = "http://www.w3.org/2000/svg";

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

class PillWidget extends WidgetType {
  constructor(
    readonly kind: AttachmentTokenKind,
    readonly display: string,
    readonly aria: string,
    readonly tooltip: string | null,
    readonly attachmentId: string | null,
    readonly unavailable: boolean,
  ) {
    super();
  }

  override eq(other: PillWidget): boolean {
    return (
      other.kind === this.kind &&
      other.display === this.display &&
      other.aria === this.aria &&
      other.tooltip === this.tooltip &&
      other.attachmentId === this.attachmentId &&
      other.unavailable === this.unavailable
    );
  }

  override toDOM(): HTMLElement {
    const pill = document.createElement("span");
    pill.className = "cm-attachment-pill";
    pill.dataset["slot"] = "attachment-pill";
    pill.dataset["kind"] = this.kind.toLowerCase();
    pill.dataset["state"] = this.unavailable ? "unavailable" : "pill";
    if (this.attachmentId !== null) {
      pill.dataset["attachmentId"] = this.attachmentId;
    }
    pill.setAttribute("role", "img");
    pill.setAttribute("aria-label", this.aria);
    if (this.tooltip !== null) {
      pill.title = this.tooltip;
    }
    const shapes = this.kind === AttachmentTokenKind.Image ? IMAGE_SHAPES : KIND_SHAPES[fileIconName(this.display, PathKind.File)];
    const label = document.createElement("span");
    label.textContent = this.display;
    pill.append(svgIcon(shapes), label);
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
  '.cm-attachment-pill[data-state="unavailable"]': { opacity: "0.5" },
});

const totalAttachments = (state: EditorView["state"]): number => Math.max(state.facet(attachmentCount), state.facet(attachmentItems).length);

function widgetForMatch(match: RegExpExecArray, state: EditorView["state"]): PillWidget | null {
  const parsed = parseAttachmentMatch(match);
  const items = state.facet(attachmentItems);
  if (parsed.mode === "link") {
    const idx = items.findIndex((item) => item.id === parsed.id);
    if (idx >= 0) {
      const item = items[idx]!;
      const number = idx + 1;
      if (parsed.kind === AttachmentTokenKind.Image) {
        const display = `Image #${number}`;
        return new PillWidget(AttachmentTokenKind.Image, display, display, `${item.name} (${display})`, parsed.id, false);
      }
      const display = item.name || parsed.label;
      return new PillWidget(AttachmentTokenKind.File, display, `File #${number}: ${display}`, `${display} (File #${number})`, parsed.id, false);
    }
    const unavailable = items.length > 0 || state.facet(attachmentCount) === 0;
    const display = parsed.kind === AttachmentTokenKind.Image ? (unavailable ? "Image removed" : "Image") : parsed.label;
    const aria = unavailable && parsed.kind !== AttachmentTokenKind.Image ? `${parsed.label} (removed)` : display;
    return new PillWidget(parsed.kind, display, aria, parsed.id, parsed.id, unavailable);
  }
  const total = totalAttachments(state);
  if (parsed.number < 1 || parsed.number > total) return null;
  const item = items[parsed.number - 1];
  const fallback = `${parsed.kind} #${parsed.number}`;
  const display = parsed.kind === AttachmentTokenKind.File && item !== undefined && item.name !== "" ? item.name : fallback;
  const aria = item !== undefined && item.name !== "" && display !== fallback ? `${fallback}: ${item.name}` : fallback;
  const tooltip = item !== undefined && item.name !== "" ? `${item.name} (${fallback})` : null;
  return new PillWidget(parsed.kind, display, aria, tooltip, item?.id ?? null, false);
}

const plugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    private readonly matcher = new MatchDecorator({
      regexp: tokenPattern(),
      decoration: (match, view) => {
        const widget = widgetForMatch(match, view.state);
        return widget === null ? null : Decoration.replace({ widget });
      },
    });

    constructor(view: EditorView) {
      this.decorations = this.matcher.createDeco(view);
    }

    update(update: ViewUpdate): void {
      const same =
        update.startState.facet(attachmentCount) === update.state.facet(attachmentCount) &&
        update.startState.facet(attachmentItems) === update.state.facet(attachmentItems);
      this.decorations = same ? this.matcher.updateDeco(update, this.decorations) : this.matcher.createDeco(update.view);
    }
  },
  { decorations: (instance) => instance.decorations, provide: (self) => EditorView.atomicRanges.of((view) => view.plugin(self)?.decorations ?? Decoration.none) },
);

export const attachmentPills = [theme, plugin];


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
    pill.dataset["target"] = this.id;
    pill.setAttribute("role", "img");
    pill.setAttribute("aria-label", `${row.prefix}: ${this.label}${unavailable ? " (unavailable)" : ""}`);
    pill.title = this.id;
    const icon = svgIcon(KIND_SHAPES[row.icon(this.id)]);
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

const fallbackKindOf = (candidate: Candidate): PillKind =>
  candidate === Candidate.Skill ? PillKind.Skill : candidate === Candidate.Prompt ? PillKind.Prompt : candidate === Candidate.Issue ? PillKind.Issue : PillKind.File;

function buildDecorations(doc: string, catalogue: ReferenceCatalogue, previous: ReadonlyMap<string, Drawn>): { readonly decorations: DecorationSet; readonly drawn: Map<string, Drawn> } {
  const builder = new RangeSetBuilder<Decoration>();
  const drawn = new Map<string, Drawn>();
  for (const token of scanReferences(doc)) {
    const key = `${token.explicitKind ?? token.sigil}:${token.id}`;
    const before = previous.get(key);
    const state = referenceState(token, catalogue, before?.state ?? null);
    if (state === ReferenceState.Text) continue;
    const kind =
      token.explicitKind ??
      (catalogue.status === CatalogueStatus.Ready ? resolveKind(token, catalogue) : null) ??
      before?.kind ??
      fallbackKindOf(token.candidate);
    const label = token.label ?? REFERENCE_KINDS[kind].label(token.id);
    drawn.set(key, { kind, state });
    builder.add(token.from, token.to, Decoration.replace({ widget: new ReferenceWidget(kind, token.id, label, state) }));
  }
  return { decorations: builder.finish(), drawn };
}

const referencePlugin = ViewPlugin.fromClass(
  class {
    decorations: DecorationSet;
    private drawn: Map<string, Drawn>;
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

export const referencePills = [referenceTheme, referencePlugin];

export type DrawnPill = { readonly kind: PillKind; readonly id: string; readonly label: string; readonly state: ReferenceState; readonly from: number; readonly to: number };

export function drawnPills(view: EditorView, kind?: PillKind): readonly DrawnPill[] {
  const found: DrawnPill[] = [];
  view.plugin(referencePlugin)?.decorations.between(0, view.state.doc.length, (from, to, value) => {
    const widget = value.spec.widget as ReferenceWidget;
    if (kind === undefined || widget.kind === kind) found.push({ kind: widget.kind, id: widget.id, label: widget.label, state: widget.state, from, to });
  });
  return found;
}

export function removeDrawnPill(view: EditorView, range: { readonly from: number; readonly to: number }): void {
  if (!drawnPills(view).some((pill) => pill.from === range.from && pill.to === range.to)) return;
  const doc = view.state.doc;
  const after = range.to < doc.length && doc.sliceString(range.to, range.to + 1) === " ";
  const before = !after && range.from > 0 && doc.sliceString(range.from - 1, range.from) === " ";
  const from = before ? range.from - 1 : range.from;
  const to = after ? range.to + 1 : range.to;
  view.dispatch({ changes: { from, to }, selection: { anchor: from }, userEvent: "delete" });
}
