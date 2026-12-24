import { ChevronDownIcon, SparklesIcon } from "lucide-react";

import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { Spinner } from "@/components/ui/spinner";
import { Textarea } from "@/components/ui/textarea";

import { Tip } from "../sidebar/Tip";
import { GitPrimary, failureOf, isCommitting, isGenerating } from "./GitPanelState";
import type { GitPanelState } from "./GitPanelState";

export const COMMIT_MESSAGE_TEXT = "Commit message";
export const GENERATE_MESSAGE_TEXT = "Generate commit message";
export const STAGE_ALL_TEXT = "Stage All";

export type CommitIntent = "commit" | "commit_push" | "amend" | "stage_all_commit";

export function CommitComposer({ state, primary, canGenerate, onMessage, onGenerate, onStageAll, onCommit }: {
  readonly state: GitPanelState;
  readonly primary: GitPrimary;
  readonly canGenerate: boolean;
  readonly onMessage: (message: string) => void;
  readonly onGenerate: () => void;
  readonly onStageAll: () => void;
  readonly onCommit: (intent: CommitIntent) => void;
}) {
  const blank = state.message.trim() === "";
  const busy = isCommitting(state) || isGenerating(state);
  const failure = failureOf(state);
  const canCommit = primary !== GitPrimary.None;
  return (
    <div data-slot="commit-composer" className="flex shrink-0 flex-col gap-2 border-b p-2">
      <div className="relative">
        <Textarea aria-label={COMMIT_MESSAGE_TEXT} placeholder="Message" rows={3} className="min-h-16 resize-none pr-10" value={state.message} disabled={isCommitting(state)}
          onChange={(event) => onMessage(event.target.value)} />
        <Tip label={GENERATE_MESSAGE_TEXT}>
          <Button type="button" variant="ghost" size="icon" className="absolute top-1 right-1 size-(--chrome-control-height)" aria-label={GENERATE_MESSAGE_TEXT} disabled={!canGenerate || busy} onClick={onGenerate}>
            {isGenerating(state) ? <Spinner aria-label="Generating" /> : <SparklesIcon aria-hidden />}
          </Button>
        </Tip>
      </div>
      <div role="group" aria-label="Commit" className="inline-flex w-full items-center rounded-lg bg-primary text-primary-foreground">
        {primary === GitPrimary.StageAll ? (
          <Tip label="Stage all changes">
            <Button type="button" size="sm" className="h-(--chrome-control-height) flex-1 rounded-r-none bg-transparent" disabled={busy} onClick={onStageAll}>+ {STAGE_ALL_TEXT}</Button>
          </Tip>
        ) : (
          <Tip label="Commit the staged changes">
            <Button type="button" size="sm" className="h-(--chrome-control-height) flex-1 rounded-r-none bg-transparent" disabled={busy || blank || !canCommit} onClick={() => onCommit("commit")}>
              {isCommitting(state) ? <Spinner aria-label="Committing" /> : null}Commit
            </Button>
          </Tip>
        )}
        <DropdownMenu>
          <Tip label="More commit actions">
            <DropdownMenuTrigger render={<Button type="button" size="icon-sm" className="size-(--chrome-control-height) rounded-l-none bg-transparent" aria-label="More commit actions" disabled={busy} />}>
              <ChevronDownIcon aria-hidden />
            </DropdownMenuTrigger>
          </Tip>
          <DropdownMenuContent align="end" className="w-56" aria-label="Commit actions">
            <DropdownMenuItem disabled={blank || primary !== GitPrimary.Commit} onClick={() => onCommit("commit_push")}>Commit &amp; Push</DropdownMenuItem>
            <DropdownMenuItem disabled={blank} onClick={() => onCommit("amend")}>Amend last commit</DropdownMenuItem>
            <DropdownMenuItem disabled={blank || !canCommit} onClick={() => onCommit("stage_all_commit")}>Stage All &amp; Commit</DropdownMenuItem>
          </DropdownMenuContent>
        </DropdownMenu>
      </div>
      {failure === null ? null : <p role="alert" className="text-xs text-destructive">{failure}</p>}
    </div>
  );
}
