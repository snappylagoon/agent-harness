import type { DelegateItem } from "../sidebar/Agents";

/** Optional SDK fields expected from sessions.delegates; older records omit them. */
export type SubAgentExecution = Pick<DelegateItem, "model"> & {
  readonly requestedReasoning?: string | null;
  readonly effectiveReasoning?: string | null;
  readonly reasoningSource?: string | null;
};

const recorded = (value: string | null | undefined): string => value?.trim() ? value : "Not recorded";

export function ExecutionDetails({ execution }: { readonly execution: SubAgentExecution | undefined }) {
  const rows = [
    ["Model", execution?.model],
    ["Requested reasoning", execution?.requestedReasoning],
    ["Effective reasoning", execution?.effectiveReasoning],
    ["Reasoning source", execution?.reasoningSource],
  ] as const;
  return (
    <dl aria-label="Sub-agent execution details" className="grid min-w-0 grid-cols-[auto_minmax(0,1fr)] gap-x-3 gap-y-1 text-xs text-muted-foreground">
      {rows.map(([label, value]) => (
        <div key={label} className="contents">
          <dt>{label}</dt>
          <dd className="min-w-0 whitespace-pre-wrap break-words">{recorded(value)}</dd>
        </div>
      ))}
    </dl>
  );
}
