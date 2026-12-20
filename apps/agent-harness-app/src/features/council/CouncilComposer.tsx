import { useState } from "react";
import { newId } from "@agent-harness/core/BrowserInput";
import { builtInPreset, COUNCIL_CONTEXT_LIMIT, COUNCIL_QUESTION_LIMIT, DEFAULT_PRESET } from "@agent-harness/plugin-council/Ui";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { useCouncilAvailable, useCouncilPresets } from "./useCouncil";
import { memberLabel } from "./Council";

type CouncilSetup = {
  readonly id: string;
  readonly sessionId: string | null;
  readonly question: string;
  readonly context: string;
  readonly preset: string;
  readonly count?: number;
};

export function useCouncilComposer(sessionId: string | null, model: string) {
  const available = useCouncilAvailable(sessionId);
  const presets = useCouncilPresets(available);
  const [draft, setDraft] = useState<CouncilSetup | null>(null);
  const setup = draft?.sessionId === sessionId ? draft : null;
  const presetId = setup?.preset ?? DEFAULT_PRESET;
  const saved = presets.data?.find((row) => row.id === presetId)?.data;
  const preset = saved ?? builtInPreset(presetId, model);
  const count = Math.min(setup?.count ?? preset?.count ?? 3, preset?.members.length ?? 3);
  const options = new Map(["ask", "plan", "code-plan", "code-review"].map((id) => [id, builtInPreset(id, model)!]));
  for (const row of presets.data ?? []) options.set(row.id, row.data);
  const update = (patch: Partial<Omit<CouncilSetup, "id" | "sessionId">>) => {
    setDraft((current) => current !== null && current.sessionId === sessionId ? { ...current, ...patch } : current);
  };
  return { available, presets, options, presetId, preset, count, setup, reset: () => setDraft(null),
    open: (question: string) => {
      if (setup !== null) return false;
      setDraft({ id: newId(), sessionId, question, context: "", preset: DEFAULT_PRESET });
      return true;
    },
    choose: (id: string, members?: number) => update({ preset: id, count: members ?? options.get(id)?.count ?? 3 }),
    editQuestion: (question: string) => update({ question }),
    editContext: (context: string) => update({ context }),
  };
}

export function CouncilComposerControls({ council, disabled, onSend }: { readonly council: ReturnType<typeof useCouncilComposer>; readonly disabled: boolean; readonly onSend: () => void }) {
  if (council.setup === null) return null;
  return <section aria-label="Set up Council" className="space-y-3 rounded-lg border bg-muted/30 p-3 text-sm">
    <div className="flex flex-wrap items-center gap-3">
      <label className="flex items-center gap-2">Preset
        <select aria-label="Council preset" className="min-w-0 rounded border bg-background p-1" value={council.presetId} disabled={disabled || council.presets.isPending || council.presets.isError} onChange={(event) => council.choose(event.target.value)}>
          {[...council.options].map(([id, preset]) => <option key={id} value={id}>{preset.name}</option>)}
        </select>
      </label>
      <label className="flex items-center gap-2">Members
        <select aria-label="Council members" className="rounded border bg-background p-1" value={council.count} disabled={disabled || council.presets.isPending || council.presets.isError} onChange={(event) => council.choose(council.presetId, Number(event.target.value))}>
          {Array.from({ length: council.preset?.members.length ?? 3 }, (_, at) => <option key={at + 1} value={at + 1}>{at + 1}</option>)}
        </select>
      </label>
    </div>
    <p className="text-xs text-muted-foreground">{council.preset?.members.slice(0, council.count).map(memberLabel).join(" · ")}</p>
    <label className="block space-y-1">Question
      <Textarea aria-label="Council question" autoFocus rows={2} maxLength={COUNCIL_QUESTION_LIMIT} value={council.setup.question} disabled={disabled} onChange={(event) => council.editQuestion(event.target.value)} />
    </label>
    <label className="block space-y-1">Context (optional)
      <Textarea aria-label="Council context" placeholder="Paste any messages or notes you want to share" rows={2} maxLength={COUNCIL_CONTEXT_LIMIT} value={council.setup.context} disabled={disabled} onChange={(event) => council.editContext(event.target.value)} />
    </label>
    {council.presets.isError ? <p role="alert">Could not load Council defaults. <button type="button" className="underline" onClick={() => void council.presets.refetch()}>Retry</button></p> : null}
    <div className="flex justify-end gap-2">
      <Button type="button" variant="ghost" size="sm" disabled={disabled} onClick={council.reset}>Cancel</Button>
      <Button type="button" size="sm" disabled={disabled || council.setup.question.trim() === "" || council.setup.question.length > COUNCIL_QUESTION_LIMIT || council.presets.isPending || council.presets.isError} onClick={onSend}>Send to Council</Button>
    </div>
  </section>;
}
