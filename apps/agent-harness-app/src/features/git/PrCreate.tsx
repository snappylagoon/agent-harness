import { GitPullRequestCreateIcon } from "lucide-react";
import type { Dispatch } from "react";

import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";

import { CreatePhase, PrTabEventKind } from "./PrTabState";
import type { PrTabEvent, PrTabState } from "./PrTabState";

/** The branch has no pull request: a short form opens one. */
export function PrCreate({ branch, defaultBase, state, dispatch, onSubmit }: {
  readonly branch: string;
  readonly defaultBase: string;
  readonly state: PrTabState;
  readonly dispatch: Dispatch<PrTabEvent>;
  readonly onSubmit: (input: { readonly title: string; readonly body: string; readonly base: string; readonly draft: boolean }) => void;
}) {
  const { createForm: form, create } = state;
  const base = form.base === "" ? defaultBase : form.base;
  const submitting = create.phase === CreatePhase.Submitting;
  const edit = (change: Partial<typeof form>): void => dispatch({ kind: PrTabEventKind.CreateEdited, change });
  return (
    <form data-slot="pr-create" className="flex flex-col gap-2 p-3" onSubmit={(event) => { event.preventDefault(); if (form.title.trim() !== "" && !submitting) onSubmit({ title: form.title.trim(), body: form.body, base, draft: form.asDraft }); }}>
      <p className="flex items-center gap-1 text-sm"><GitPullRequestCreateIcon aria-hidden className="size-4 shrink-0" /><span className="min-w-0 truncate" title={branch}>{branch}</span></p>
      <p className="text-xs text-muted-foreground">This branch has no pull request yet.</p>
      <Input aria-label="Pull request title" placeholder="Title" value={form.title} disabled={submitting} onChange={(event) => edit({ title: event.target.value })} />
      <Input aria-label="Base branch" placeholder="Base branch" value={base} disabled={submitting} onChange={(event) => edit({ base: event.target.value })} />
      <Textarea aria-label="Pull request description" placeholder="Description" rows={5} value={form.body} disabled={submitting} onChange={(event) => edit({ body: event.target.value })} />
      <label className="flex items-center gap-2 text-sm"><Switch checked={form.asDraft} disabled={submitting} onCheckedChange={(checked) => edit({ asDraft: checked })} aria-label="Open as draft" />Open as draft</label>
      {create.phase === CreatePhase.Failed ? <p role="alert" className="text-xs text-destructive">{create.message}</p> : null}
      <Button type="submit" size="sm" disabled={form.title.trim() === "" || submitting}>{submitting ? "Creating…" : "Create pull request"}</Button>
    </form>
  );
}
