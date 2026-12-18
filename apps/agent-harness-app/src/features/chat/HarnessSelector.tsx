import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";

import type { AgentClient } from "@agent-harness/client-sdk";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { notifyError } from "../../lib/Toast";
import { iconOf } from "../models/AiIcons";
import { ChipRow, FILTER_CHIP } from "../models/ChipRow";
import type { ChipSpec } from "../models/ChipRow";
import { Mark } from "../models/ModelPicker";
import { DefaultMark } from "@/components/ui/default-mark";
import type { DraftHarness, DraftModel } from "../models/Offerings";
import { INHERIT_HARNESS } from "../sessions/HarnessChoices";
import { useHarnessStatus } from "../settings/UseHarnessStatus";
import type { HarnessWire } from "../settings/HarnessesModel";
import { HarnessPickEventType, IDLE_HARNESS_PICK, carryModel, composerHarnessChoices, effectiveHarness, harnessLabel, layerWithHarness, reduceHarnessPick, shownHarness } from "./HarnessSelectorModel";
import type { HarnessPick } from "./HarnessSelectorModel";
import { choiceOf, withChoice } from "./Settings";
import type { ModelChoice } from "./Settings";
import { carryEffort, harnessEntries } from "./Models";

// The Harness section of the Model Selector popover (docs/APP.md), between the model list and the Reasoning section: which program runs the session's loop (the built-in
// harness "agha", or a subscription harness, docs/HARNESSES.md). It reads the same choices as the Session settings field (`harnessChoices`: a harness that is not ready is
// disabled with its hint) and writes the same session settings layer key `harness` (`sessions.settings.update`, replace plus expectedVersion; the default removes the key). The
// pick is one state (HarnessSelectorModel.ts): a pick made while a save is in flight waits and goes after it. On the landing there is no session: the choice is the caller's `draft`.
// The selection is always shown by name; the built-in harness carries a soft "D" marker (`DefaultMark`).

type Client = AgentClient;

/** Carry a compatible model and reasoning level, otherwise use the new harness's discovered defaults. The default loop lists enabled gateway offerings. */
async function carriedChoice(client: Client, harness: string, current: ModelChoice): Promise<ModelChoice> {
  if (current.model === "" && harness === INHERIT_HARNESS) return current;
  const nativeModels = harness === INHERIT_HARNESS ? [] : (await client.harnesses.models({ harnessId: harness as never })).harnesses[0]?.models ?? [];
  const listed = harness === INHERIT_HARNESS
    ? (await client.models.list({})).items.filter((offering) => offering.enabled).map((offering) => offering.address)
    : nativeModels.map((model) => model.id);
  const model = carryModel(current.model, listed) || (nativeModels.find((item) => item.isDefault) ?? nativeModels[0])?.id || "";
  const nativeEntry = harnessEntries([{ harnessId: harness, name: harness, models: nativeModels }]).find(entry => entry.address === model);
  return { model, reasoning: model === "" ? "" : harness === INHERIT_HARNESS ? current.reasoning : carryEffort(nativeEntry, current.reasoning) };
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
  const running = chosen !== INHERIT_HARNESS ? chosen : draft === undefined ? effectiveHarness(settings.data?.settings.inherited ?? settings.data?.settings.effective) : INHERIT_HARNESS;

  const save = useMutation({
    mutationFn: async (value: string) => {
      // the layer and its version are read again: a pick that waited saw an older version
      const fresh = await client.sessions.settings.get({ sessionId: sessionId as string });
      const current = choiceOf(labelsRef.current);
      const next = await carriedChoice(client, value, current);
      const saved = await client.sessions.settings.update({ sessionId: sessionId as string, config: layerWithHarness(fresh.settings.config as Record<string, unknown>, value) as never, replace: true, expectedVersion: fresh.settings.version });
      try {
        if (next.model !== current.model || next.reasoning !== current.reasoning) {
          const updated = await client.sessions.update({ sessionId: sessionId as string, labels: withChoice(labelsRef.current, next) });
          await queries.cancelQueries({ queryKey: keys.sessions.get(sessionId as string), exact: true });
          queries.setQueryData<Awaited<ReturnType<Client["sessions"]["get"]>>>(keys.sessions.get(sessionId as string), previous => previous === undefined ? previous : { ...previous, session: updated.session });
        }
      } finally {
        await queries.cancelQueries({ queryKey: keys.sessions.settings(sessionId as string), exact: true });
        queries.setQueryData(keys.sessions.settings(sessionId as string), { settings: saved.settings });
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
  useEffect(() => {
    step({ type: HarnessPickEventType.Observed, value: storedLayer });
  }, [storedLayer, pick.kind]);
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

/** The chip id of the built-in harness: the toggle group ignores an empty value, and the built-in harness's own value is the empty string (the layer key is removed). */
export const BUILTIN_CHIP_ID = "builtin";
const chipId = (value: string): string => (value === "" ? BUILTIN_CHIP_ID : value);
const chipValue = (id: string): string => (id === BUILTIN_CHIP_ID ? "" : id);

/** The Harness section: the label and the selected name at the top, then one segment per choice (disabled ones say why in their description and tooltip). */
export function HarnessSection({ picker }: { picker: HarnessPicker }) {
  const { chosen, running, choices, wires, apply } = picker;
  const shown = harnessLabel(running, wires);
  // one chip per choice, the same chips as the provider filter of the model list: the soft "D" of the default sits after its name; a harness that is not ready is dimmed and says why
  const chips: ChipSpec[] = choices.map((choice) => {
    const label = harnessLabel(choice.value, wires);
    return {
      id: chipId(choice.value),
      label: label.name,
      mark: choice.isDefault ? <Mark name="" /> : <Mark name={label.name} icon={iconOf({ providerId: choice.value }, choice.value)} />,
      trailing: choice.isDefault ? <DefaultMark className="group-aria-pressed/chip:bg-primary-foreground/20 group-aria-pressed/chip:text-primary-foreground" /> : undefined,
      disabled: choice.disabled,
      hint: choice.hint ?? choice.label,
    };
  });
  return (
    <section aria-label="Harness" data-slot="harness-section" className="shrink-0 border-t px-3 py-2.5">
      <div className="mb-2 flex items-center gap-2 text-sm">
        <span className="text-muted-foreground">Harness</span>
        <span className="truncate font-medium" data-slot="harness-name">{shown.name}</span>
        {shown.isDefault ? <DefaultMark /> : null}
      </div>
      <ChipRow
        label="Harness"
        overflowLabel="More harnesses"
        marks
        className="px-0 pb-0"
        chipClassName={FILTER_CHIP}
        value={chipId(chosen)}
        chips={chips}
        onSelect={(id) => {
          const choice = choices.find((one) => one.value === chipValue(id));
          if (choice !== undefined && !choice.disabled) apply(choice.value);
        }}
      />
      {choices.map((choice) => (choice.hint !== null && choice.value === chosen ? <p key={choice.value} className="mt-1.5 truncate text-xs text-muted-foreground">{choice.hint}</p> : null))}
    </section>
  );
}
