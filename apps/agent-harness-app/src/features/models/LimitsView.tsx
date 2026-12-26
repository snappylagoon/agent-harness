import { tokenLimitViews } from "./Limits";
import type { ModelLimits } from "./Limits";

/** Exact values stay visible; source details are inspectable without adding a separate picker action. */
export function LimitsView({ limits, compact = false }: { readonly limits?: ModelLimits; readonly compact?: boolean }) {
  const views = tokenLimitViews(limits);
  if (compact) return (
    <span className="flex flex-wrap gap-x-3 gap-y-0.5 text-xs text-muted-foreground" aria-label="Token limits">
      {views.map((view) => <span key={view.label} title={`${view.explanation} ${view.label}: ${view.text}${view.source === undefined ? "" : ` tokens; ${view.source}`}`}>{view.shortLabel} {view.text}</span>)}
      {limits?.refreshSummary === undefined ? null : <span title={limits.metadataEvidence}>{limits.refreshSummary}</span>}
    </span>
  );
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-1 text-xs" aria-label="Token limits">
      {views.map((view) => <div key={view.label} className="contents">
        <dt className="text-muted-foreground" title={view.explanation}>{view.label}</dt>
        <dd className="min-w-0 tabular-nums" title={view.source}>{view.text}{view.source === undefined ? null : <span className="mt-0.5 block break-words text-muted-foreground">{view.source}</span>}</dd>
      </div>)}
    </dl>
  );
}
