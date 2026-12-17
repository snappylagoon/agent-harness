import { REFERENCE_KINDS } from "../editor/ReferenceTokens";
import type { PillKind } from "../editor/ReferenceTokens";
import { KIND_SHAPES } from "../editor/PillIcons";

// A skill, file or folder chip in a sent message: the look of the composer's reference pill (`.cm-reference-pill`), a view over the token in the text.

export function ReferenceChip({ kind, id, label }: { readonly kind: PillKind; readonly id: string; readonly label: string }) {
  const row = REFERENCE_KINDS[kind];
  return (
    <span
      data-slot="reference-chip"
      data-kind={kind}
      role="img"
      aria-label={`${row.prefix}: ${label}`}
      title={id}
      className="mx-px inline-flex h-5 select-none items-center gap-1 whitespace-nowrap rounded-full bg-muted px-2 align-middle text-xs leading-5 text-foreground"
    >
      <svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true" className="flex-none" style={{ color: `var(${row.colorToken})` }}>
        {KIND_SHAPES[row.icon(id)].map(([tag, attributes], index) => {
          const Shape = tag as "path";
          return <Shape key={index} {...attributes} />;
        })}
      </svg>
      <span>{label}</span>
    </span>
  );
}
