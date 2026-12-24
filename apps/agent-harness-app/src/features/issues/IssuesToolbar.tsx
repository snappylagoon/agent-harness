import { RefreshCwIcon } from "lucide-react";
import { useEffect, useState } from "react";
import type { ReactNode } from "react";

import { useLocalization } from "@agent-harness/i18n/react";

import { Button } from "@/components/ui/button";
import { ChoiceSelect } from "@/components/ui/choice-select";
import { Input } from "@/components/ui/input";

import { Tip } from "../sidebar/Tip";
import type { GitIssuesPage } from "../../client/Issues";
import { IssueSortKey, IssueStateFilter, issueCountLabel } from "./IssuesState";
import type { IssueCapabilityFlags, IssuesFilterState } from "./IssuesState";

export const FILTER_DEBOUNCE_MS = 250;
const CONTROL = "h-(--chrome-control-height)";
const SELECT = `${CONTROL} min-w-0 shrink-0 rounded-md border border-input bg-transparent px-2 text-xs`;

/** A text field that commits its value after the person stops typing. */
function DebouncedInput({ value, label, onCommit, className }: { readonly value: string; readonly label: string; readonly onCommit: (value: string) => void; readonly className?: string }) {
  const [text, setText] = useState(value);
  useEffect(() => { setText(value); }, [value]);
  useEffect(() => {
    if (text === value) return undefined;
    const timer = setTimeout(() => onCommit(text), FILTER_DEBOUNCE_MS);
    return () => clearTimeout(timer);
  }, [text, value, onCommit]);
  return <Input type="search" aria-label={label} placeholder={label} value={text} onChange={(event) => setText(event.target.value)} className={`${CONTROL} ${className ?? ""}`} />;
}

const splitLabels = (text: string): readonly string[] => text.split(",").map((one) => one.trim()).filter((one) => one !== "");

export function IssuesToolbar({ filter, flags, page, refreshing, trailing, onChange, onNext, onPrevious, onRefresh }: {
  readonly filter: IssuesFilterState;
  /** What the provider supports; `null` before the first answer: no optional control shows. */
  readonly flags: IssueCapabilityFlags | null;
  readonly page: GitIssuesPage | null;
  readonly refreshing: boolean;
  readonly trailing?: ReactNode;
  readonly onChange: (change: Partial<Omit<IssuesFilterState, "cursor" | "cursorStack">>) => void;
  readonly onNext: (cursor: string) => void;
  readonly onPrevious: () => void;
  readonly onRefresh: () => void;
}) {
  const { engine } = useLocalization();
  const t = engine.t;
  const stateText = { [IssueStateFilter.Open]: t("app.issues.stateOpen"), [IssueStateFilter.Closed]: t("app.issues.stateClosed"), [IssueStateFilter.All]: t("app.issues.stateAll") };
  const sortText = { [IssueSortKey.Updated]: t("app.issues.sortUpdated"), [IssueSortKey.Created]: t("app.issues.sortCreated"), [IssueSortKey.Comments]: t("app.issues.sortComments") };
  const next = page?.nextCursor;
  return (
    <div data-slot="issues-toolbar" className="flex shrink-0 flex-col border-b">
      <div className="flex h-(--chrome-height) min-w-0 items-center gap-1 px-2">
        {flags?.canSearch === true ? <DebouncedInput value={filter.query} label={t("app.issues.searchLabel")} onCommit={(query) => onChange({ query })} className="flex-1" /> : <span className="flex-1" />}
        <Tip label={t("app.issues.refresh")}>
          <Button type="button" variant="ghost" size="icon" className="size-(--chrome-control-height)" aria-label={t("app.issues.refresh")} disabled={refreshing} onClick={onRefresh}><RefreshCwIcon aria-hidden className={refreshing ? "animate-spin" : ""} /></Button>
        </Tip>
        {trailing}
      </div>
      <div className="flex h-(--chrome-height) min-w-0 items-center gap-1 overflow-x-auto px-2 whitespace-nowrap">
        <ChoiceSelect aria-label={t("app.issues.stateLabel")} className={SELECT} value={filter.state} options={Object.values(IssueStateFilter).map((one) => ({ value: one, label: stateText[one] }))} onChange={(state) => onChange({ state })} />
        <ChoiceSelect aria-label={t("app.issues.sortLabel")} className={SELECT} value={filter.sort} options={Object.values(IssueSortKey).map((one) => ({ value: one, label: sortText[one] }))} onChange={(sort) => onChange({ sort })} />
        <DebouncedInput value={filter.assignee} label={t("app.issues.assigneeLabel")} onCommit={(assignee) => onChange({ assignee: assignee.trim() })} className="w-28 shrink-0" />
        <DebouncedInput value={filter.author} label={t("app.issues.authorLabel")} onCommit={(author) => onChange({ author: author.trim() })} className="w-28 shrink-0" />
        {flags?.canFilterLabels === true ? <DebouncedInput value={filter.labels.join(", ")} label={t("app.issues.labelsLabel")} onCommit={(text) => onChange({ labels: splitLabels(text) })} className="w-32 shrink-0" /> : null}
      </div>
      <div className="flex h-(--chrome-height) min-w-0 items-center gap-1 px-2 text-xs">
        <span data-slot="issues-count" className="min-w-0 flex-1 truncate text-muted-foreground">{page === null ? "" : issueCountLabel(page)}</span>
        <Button type="button" size="xs" variant="ghost" className={CONTROL} disabled={filter.cursorStack.length === 0} onClick={onPrevious}>{t("app.issues.previous")}</Button>
        <Button type="button" size="xs" variant="ghost" className={CONTROL} disabled={next === undefined} onClick={() => { if (next !== undefined) onNext(next); }}>{t("app.issues.next")}</Button>
      </div>
    </div>
  );
}
