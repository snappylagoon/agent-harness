import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useRef, useState } from "react";

import type { AgentClient } from "@agent-harness/client-sdk";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { notifyError } from "../../lib/Toast";
import { iconOf } from "../models/AiIcons";
import { Mark } from "../models/ModelPicker";
import { cn } from "cn";
import type { DraftHarness, DraftModel } from "../models/Offerings";
import { DEFAULT_MARK_TITLE, INHERIT_HARNESS } from "../sessions/HarnessChoices";
import { useHarnessStatus } from "../settings/UseHarnessStatus";
import type { HarnessWire } from "../settings/HarnessesModel";
import { Tip, TooltipGroup } from "../sidebar/Tip";
import { HarnessPickEventType, IDLE_HARNESS_PICK, carryModel, composerHarnessChoices, effectiveHarness, harnessLabel, layerWithHarness, reduceHarnessPick, shownHarness } from "./HarnessSelectorModel";
import type { HarnessPick } from "./HarnessSelectorModel";
import { choiceOf, withChoice } from "./Settings";
import type { ModelChoice } from "./Settings";

// The Harness section of the Model Selector popover (docs/APP.md), between the model list and the Reasoning section: which program runs the session's loop (the built-in
// harness "agha", or a subscription harness, docs/HARNESSES.md). It reads the same choices as the Session settings field (`harnessChoices`: a harness that is not ready is
// disabled with its hint) and writes the same session settings layer key `harness` (`sessions.settings.update`, replace plus expectedVersion; the default removes the key). The
// pick is one state (HarnessSelectorModel.ts): a pick made while a save is in flight waits and goes after it. On the landing there is no session: the choice is the caller's `draft`.
// The selection is always shown by name; the built-in harness carries a soft "D" marker (`DefaultMark`).

type Client = AgentClient;

/** The model the new harness lists (a harness model id), else none: the default loop lists the enabled gateway offerings. Reasoning of a harness model is unknown, so it goes. */
async function carriedChoice(client: Client, harness: string, current: ModelChoice): Promise<ModelChoice> {
  if (current.model === "") return current;
  const listed = harness === INHERIT_HARNESS
    ? (await client.models.list({})).items.filter((offering) => offering.enabled).map((offering) => offering.address)
    : ((await client.harnesses.models({ harnessId: harness as never })).harnesses[0]?.models ?? []).map((model) => model.id);
  const model = carryModel(current.model, listed);
  return { model, reasoning: model === "" || harness !== INHERIT_HARNESS ? "" : current.reasoning };
}

export type HarnessPicker = { readonly chosen: string; readonly running: string; readonly choices: ReturnType<typeof composerHarnessChoices>; readonly wires: readonly HarnessWire[]; readonly apply: (value: string) => void };

/** The state of the harness choice (one reducer, HarnessSelectorModel.ts): what is chosen and runs, the options, and the pick. The Model Selector owns it, so a save outlives the popover. */
export function useHarnessPicker({ sessionId, labels, draft, draftModel }: { sessionId: string | null; labels: Readonly<Record<string, string>> | undefined; draft?: DraftHarness | undefined; draftModel?: DraftModel | undefined }): HarnessPicker {
  const client = useClient();
  const queries = useQueryClient();
  const status = useHarnessStatus();
  const wires = status.data?.harnesses ?? [];
  const [pick, setPick] = useState<HarnessPick>(IDLE_HARNESS_PICK);
  const pickRef = useRef<HarnessPick>(IDLE_HARNESS_PICK);
  const labelsRef = useRef(labels);
  labelsRef.current = labels;
  const settings = useQuery({ queryKey: keys.sessions.settings(sessionId ?? ""), enabled: sessionId !== null, queryFn: () => client.sessions.settings.get({ sessionId: sessionId as string }), retry: false });
  const layer = settings.data?.settings.config as Record<string, unknown> | undefined;
  const storedLayer = typeof layer?.["harness"] === "string" ? (layer["harness"] as string) : INHERIT_HARNESS;
  // `chosen` is the layer value ("" is the default); `running` is the harness that runs, the inherited one when the layer has none
  const chosen = draft === undefined ? shownHarness(pick, storedLayer) : draft.value;
  const running = chosen !== INHERIT_HARNESS ? chosen : draft === undefined ? effectiveHarness(settings.data?.settings.effective) : INHERIT_HARNESS;

  const save = useMutation({
    mutationFn: async (value: string) => {
      // the layer and its version are read again: a pick that waited saw an older version
      const fresh = await client.sessions.settings.get({ sessionId: sessionId as string });
      await client.sessions.settings.update({ sessionId: sessionId as string, config: layerWithHarness(fresh.settings.config as Record<string, unknown>, value) as never, replace: true, expectedVersion: fresh.settings.version });
      const current = choiceOf(labelsRef.current);
      const next = await carriedChoice(client, value, current);
      if (next.model !== current.model || next.reasoning !== current.reasoning) {
        await client.sessions.update({ sessionId: sessionId as string, labels: withChoice(labelsRef.current, next) });
      }
    },
  });
  const step = (event: Parameters<typeof reduceHarnessPick>[1]): void => {
    const next = reduceHarnessPick(pickRef.current, event);
    pickRef.current = next.state;
    setPick(next.state);
    if (next.send !== null) send(next.send);
  };
  const send = (value: string): void => {
    save.mutate(value, {
      onSuccess: () => step({ type: HarnessPickEventType.Saved, value }),
      onError: (error) => {
        notifyError(error);
        step({ type: HarnessPickEventType.SaveFailed, value });
      },
      onSettled: () => void queries.invalidateQueries({ queryKey: keys.sessions.settings(sessionId ?? "") }).then(() => queries.invalidateQueries({ queryKey: keys.sessions.all })),
    });
  };
  const apply = (value: string): void => {
    if (draft === undefined) {
      step({ type: HarnessPickEventType.Picked, value });
    } else {
      draft.onChange(value);
      if (draftModel !== undefined) void carriedChoice(client, value, draftModel.value).then(draftModel.onChange, notifyError);
    }
  };

  return { chosen, running, choices: composerHarnessChoices(wires, chosen === INHERIT_HARNESS ? null : chosen), wires, apply };
}

/** The soft "D" badge beside the name of the default harness; its tooltip says "Default". */
export function DefaultMark({ className }: { className?: string }) {
  return (
    <Tip label={DEFAULT_MARK_TITLE}>
      <span data-slot="default-mark" className={cn("inline-flex size-4 shrink-0 items-center justify-center rounded-sm bg-muted text-[10px] leading-none font-medium text-muted-foreground", className)}>D</span>
    </Tip>
  );
}

/** The Harness section: the label and the selected name at the top, then one segment per choice (disabled ones say why in their description and tooltip). */
export function HarnessSection({ picker }: { picker: HarnessPicker }) {
  const { chosen, running, choices, wires, apply } = picker;
  const shown = harnessLabel(running, wires);
  return (
    <section aria-label="Harness" data-slot="harness-section" className="shrink-0 border-t px-3 py-2.5">
      <div className="mb-2 flex items-center gap-2 text-sm">
        <span className="text-muted-foreground">Harness</span>
        <span className="truncate font-medium" data-slot="harness-name">{shown.name}</span>
        {shown.isDefault ? <DefaultMark /> : null}
      </div>
      <TooltipGroup>
        <div role="radiogroup" aria-label="Harness" className="flex flex-nowrap gap-1 overflow-x-auto">
          {choices.map((choice) => {
            const label = harnessLabel(choice.value, wires);
            const on = choice.value === chosen;
            return (
              <Tip key={choice.value} label={choice.hint ?? choice.label}>
                <button
                  type="button"
                  role="radio"
                  aria-checked={on}
                  aria-disabled={choice.disabled || undefined}
                  aria-label={choice.label}
                  data-harness={choice.value}
                  data-disabled={choice.disabled ? "" : undefined}
                  className={cn("flex h-7 shrink-0 items-center gap-1.5 rounded-md border px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring", on ? "border-primary bg-primary text-primary-foreground" : "border-input hover:bg-muted", choice.disabled && "cursor-not-allowed opacity-50")}
                  onClick={() => {
                    if (!choice.disabled) apply(choice.value);
                  }}
                >
                  {choice.isDefault ? <Mark name="" /> : <Mark name={label.name} icon={iconOf(undefined, choice.value)} />}
                  <span className="max-w-[8rem] truncate">{label.name}</span>
                  {choice.isDefault ? <DefaultMark className={on ? "bg-primary-foreground/20 text-primary-foreground" : ""} /> : null}
                </button>
              </Tip>
            );
          })}
        </div>
      </TooltipGroup>
      {choices.map((choice) => (choice.hint !== null && choice.value === chosen ? <p key={choice.value} className="mt-1.5 truncate text-xs text-muted-foreground">{choice.hint}</p> : null))}
    </section>
  );
}
