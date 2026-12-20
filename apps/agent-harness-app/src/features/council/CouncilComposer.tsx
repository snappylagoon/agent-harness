import { useState } from "react";
import { builtInPreset, DEFAULT_PRESET } from "@agent-harness/plugin-council/Ui";
import { useCouncilAvailable, useCouncilPresets } from "./useCouncil";
import { memberLabel } from "./Council";

export type CouncilChoice = { readonly sessionId: string | null; readonly preset: string; readonly count: number };

export function useCouncilComposer(sessionId: string | null, model: string) {
  const available = useCouncilAvailable(sessionId);
  const presets = useCouncilPresets(available);
  const [choice, setChoice] = useState<CouncilChoice | null>(null);
  const selected = choice?.sessionId === sessionId ? choice : null;
  const presetId = selected?.preset ?? DEFAULT_PRESET;
  const saved = presets.data?.find((row) => row.id === presetId)?.data;
  const preset = saved ?? builtInPreset(presetId, model);
  const count = Math.min(selected?.count ?? preset?.count ?? 3, preset?.members.length ?? 3);
  const options = new Map(["ask", "plan", "code-plan", "code-review"].map((id) => [id, builtInPreset(id, model)!]));
  for (const row of presets.data ?? []) options.set(row.id, row.data);
  return { available, presets, options, presetId, preset, count, reset: () => setChoice(null),
    choose: (id: string, members?: number) => setChoice({ sessionId, preset: id, count: members ?? options.get(id)?.count ?? 3 }),
  };
}

export function CouncilComposerControls({ council, disabled }: { readonly council: ReturnType<typeof useCouncilComposer>; readonly disabled: boolean }) {
  return <section aria-label="Council options" className="rounded-lg border bg-muted/30 p-3 text-sm">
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
      <span className="text-xs text-muted-foreground">For this run</span>
    </div>
    <p className="mt-2 text-xs text-muted-foreground">{council.preset?.members.slice(0, council.count).map(memberLabel).join("; ")}</p>
    {council.presets.isError ? <p role="alert">Could not load Council defaults. <button type="button" className="underline" onClick={() => void council.presets.refetch()}>Retry</button></p> : null}
  </section>;
}
