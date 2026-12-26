import type { DelegateItem } from "../sidebar/Agents";

/** Nested sessions.delegates contract; optional for older hosts and SDKs. */
export type SubAgentExecution = Pick<DelegateItem, "model"> & {
  readonly execution?: {
    readonly requested: { readonly model: string | null; readonly reasoning: string | null };
    readonly modelSource: string;
    readonly reasoningSource: string;
    readonly effective: { readonly model: string | null; readonly reasoning: string | null; readonly source: string };
  };
};

const recorded = (value: string | null | undefined): string => value?.trim() ? value : "Not recorded";

export function ExecutionDetails({ execution }: { readonly execution: SubAgentExecution | undefined }) {
  const rows = [
    ["Model", execution?.model],
    ["Requested model", execution?.execution?.requested.model],
    ["Effective model", execution?.execution?.effective.model],
    ["Requested reasoning", execution?.execution?.requested.reasoning],
    ["Effective reasoning", execution?.execution?.effective.reasoning],
    ["Reasoning source", execution?.execution?.reasoningSource],
    ["Effective evidence source", execution?.execution?.effective.source],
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
