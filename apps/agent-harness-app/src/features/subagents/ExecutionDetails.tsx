import { ChevronRight } from "lucide-react";
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from "@/components/ui/collapsible";
import type { SubagentItem } from "../sidebar/Agents";

/** Nested sessions.subagents contract; optional for older hosts. */
export type SubAgentExecution = Pick<SubagentItem, "model" | "execution">;

const recorded = (value: string | null | undefined): string => value?.trim() ? value : "Not recorded";

export function ExecutionDetails({ execution }: { readonly execution: SubAgentExecution | undefined }) {
  const rows = [
    ["Harness", execution?.execution?.harness],
    ["Model", execution?.model],
    ["Requested model", execution?.execution?.requested.model],
    ["Effective model", execution?.execution?.effective.model],
    ["Requested reasoning", execution?.execution?.requested.reasoning],
    ["Effective reasoning", execution?.execution?.effective.reasoning],
    ["Reasoning source", execution?.execution?.reasoningSource],
    ["Effective evidence source", execution?.execution?.effective.source],
  ] as const;
  return (
    <Collapsible className="min-w-0 text-xs text-muted-foreground">
      <CollapsibleTrigger className="group flex items-center gap-1 hover:text-foreground">
        <ChevronRight className="size-3 group-aria-expanded:rotate-90" aria-hidden="true" />
        Execution details
      </CollapsibleTrigger>
      <CollapsibleContent>
        <dl aria-label="Sub-agent execution details" className="mt-2 grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1">
          {rows.map(([label, value]) => (
            <div key={label} className="contents">
              <dt>{label}</dt>
              <dd className="min-w-0 whitespace-pre-wrap break-words">{recorded(value)}</dd>
            </div>
          ))}
        </dl>
      </CollapsibleContent>
    </Collapsible>
  );
}
