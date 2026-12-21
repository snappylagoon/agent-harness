import { ChevronDownIcon, ChevronRightIcon } from "lucide-react";
import type { ReactNode } from "react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";

import { ToolGroupKind } from "../../../../../packages/core/src/ToolGroups";
import { ScrollPages } from "./ScrollPages";
import { sectionLabel } from "./ToolGroups";
import type { GroupedTool, ToolSection } from "./ToolGroups";


function SectionHead({ section, open, onToggle, onEdit, onDelete }: { readonly section: ToolSection; readonly open: boolean; readonly onToggle: () => void; readonly onEdit: () => void; readonly onDelete: () => void }) {
  const Chevron = open ? ChevronDownIcon : ChevronRightIcon;
  return (
    <div data-slot="group-head" className="sticky top-0 z-20 flex h-(--chrome-control-height) items-center gap-2 bg-background">
      <h3 className="min-w-0 flex-1 text-sm font-medium">
        <button type="button" className="flex h-(--chrome-control-height) w-full min-w-0 items-center gap-2 text-left" aria-expanded={open} aria-controls={`tool-group-${section.id}`} onClick={onToggle}>
          <Chevron className="size-4 shrink-0" aria-hidden="true" />
          <span className="truncate">{section.name}</span>
          <span data-slot="group-count" className="shrink-0 text-xs font-normal tabular-nums text-muted-foreground">{sectionLabel(section)}</span>
        </button>
      </h3>
      {section.kind === ToolGroupKind.Custom ? (
        <div className="flex shrink-0 items-center gap-1">
          <Button type="button" variant="ghost" size="sm" aria-label={`Edit ${section.name}`} onClick={onEdit}>Edit</Button>
          <Button type="button" variant="ghost" size="sm" aria-label={`Delete ${section.name}`} onClick={onDelete}>Delete</Button>
        </div>
      ) : (
        <Badge variant="outline" className="shrink-0">derived</Badge>
      )}
    </div>
  );
}

export function ToolGroupsView<T extends GroupedTool>({
  sections,
  collapsed,
  onToggle,
  onEdit,
  onDelete,
  resetKey,
  children,
}: {
  readonly sections: readonly ToolSection<T>[];
  readonly collapsed: ReadonlySet<string>;
  readonly onToggle: (id: string) => void;
  readonly onEdit: (id: string) => void;
  readonly onDelete: (id: string) => void;
  readonly resetKey: string;
  readonly children: (tools: readonly T[]) => ReactNode;
}) {
  return (
    <ScrollPages items={sections} resetKey={resetKey}>
      {(visible) => (
        <div className="flex flex-col gap-4">
          {visible.map((section) => {
            const open = !collapsed.has(section.id);
            return (
              <section key={section.id} data-group={section.id} aria-label={`Group ${section.name}`} className="flex flex-col gap-2 [&_[data-slot=table-header]_th]:top-(--chrome-control-height)!">
                <SectionHead section={section} open={open} onToggle={() => onToggle(section.id)} onEdit={() => onEdit(section.id)} onDelete={() => onDelete(section.id)} />
                <div id={`tool-group-${section.id}`} hidden={!open}>
                  {open ? (section.tools.length === 0 ? <p data-slot="matches-nothing" className="text-sm text-muted-foreground">This group matches nothing now: its members name no tool that is mounted.</p> : children(section.tools)) : null}
                </div>
              </section>
            );
          })}
        </div>
      )}
    </ScrollPages>
  );
}
