import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDownIcon } from "lucide-react";
import { useRef, useState } from "react";

import { DropdownMenu, DropdownMenuContent, DropdownMenuRadioGroup, DropdownMenuRadioItem, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { InputGroupButton } from "@/components/ui/input-group";
import type { AgentClient } from "@agent-harness/client-sdk";

import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { notifyError } from "../../lib/Toast";
import { iconOf } from "../models/AiIcons";
import { Mark } from "../models/ModelPicker";
import type { DraftHarness, DraftModel } from "../models/Offerings";
import { INHERIT_HARNESS } from "../sessions/HarnessChoices";
import { useHarnessStatus } from "../settings/UseHarnessStatus";
import { Tip, TooltipGroup } from "../sidebar/Tip";
import { LABEL_HIDDEN, LabelTier } from "./ComposerCompact";
import { HarnessPickEventType, IDLE_HARNESS_PICK, carryModel, composerHarnessChoices, effectiveHarness, harnessButtonLabel, layerWithHarness, reduceHarnessPick, shownHarness } from "./HarnessSelectorModel";
import type { HarnessPick } from "./HarnessSelectorModel";
import { choiceOf, withChoice } from "./Settings";
import type { ModelChoice } from "./Settings";

// The Harness selector of the composer footer, next to the Model Selector: which program runs the session's loop (the default agent-harness loop, or a subscription
// harness, docs/HARNESSES.md). It reads the same choices as the Session settings field (`harnessChoices`: a harness that is not ready is disabled with its hint) and
// writes the same session settings layer key `harness` (`sessions.settings.update`, replace plus expectedVersion; the default removes the key). The pick is one state
// (HarnessSelectorModel.ts): a pick made while a save is in flight waits and goes after it. On the landing there is no session: the choice is the caller's `draft`.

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

export function HarnessSelector({ sessionId, labels, draft, draftModel }: { sessionId: string | null; labels: Readonly<Record<string, string>> | undefined; draft?: DraftHarness; draftModel?: DraftModel }) {
  const client = useClient();
  const queries = useQueryClient();
  const status = useHarnessStatus();
  const wires = status.data?.harnesses ?? [];
  const [open, setOpen] = useState(false);
  const [pick, setPick] = useState<HarnessPick>(IDLE_HARNESS_PICK);
  const pickRef = useRef<HarnessPick>(IDLE_HARNESS_PICK);
  const labelsRef = useRef(labels);
  labelsRef.current = labels;
  const settings = useQuery({ queryKey: keys.sessions.settings(sessionId ?? ""), enabled: sessionId !== null, queryFn: () => client.sessions.settings.get({ sessionId: sessionId as string }), retry: false });
  const layer = settings.data?.settings.config as Record<string, unknown> | undefined;
  const storedLayer = typeof layer?.["harness"] === "string" ? (layer["harness"] as string) : INHERIT_HARNESS;
  // `chosen` is the layer value (the radio: "" is the default); `running` is the harness that runs, the inherited one when the layer has none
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
    setOpen(false);
    if (draft === undefined) {
      step({ type: HarnessPickEventType.Picked, value });
    } else {
      draft.onChange(value);
      if (draftModel !== undefined) void carriedChoice(client, value, draftModel.value).then(draftModel.onChange, notifyError);
    }
  };

  const choices = composerHarnessChoices(wires, chosen === INHERIT_HARNESS ? null : chosen);
  const name = harnessButtonLabel(running, wires);
  const tip = running === INHERIT_HARNESS ? "Harness: default" : `Harness: ${name}`;
  return (
    <DropdownMenu open={open} onOpenChange={setOpen}>
      <Tip label={tip}>
        <DropdownMenuTrigger render={<InputGroupButton type="button" aria-label="Choose harness" data-slot="harness-selector" data-choice={running} />}>
          {running === INHERIT_HARNESS ? <Mark name="" /> : <Mark name={name} icon={iconOf(undefined, running)} />}
          <span className={`max-w-[min(8rem,24cqw)] truncate ${LABEL_HIDDEN[LabelTier.Harness]}`}>{name}</span>
          <ChevronDownIcon aria-hidden className={LABEL_HIDDEN[LabelTier.Harness]} />
        </DropdownMenuTrigger>
      </Tip>
      <DropdownMenuContent side="top" align="start" className="w-64">
        <DropdownMenuRadioGroup value={chosen} onValueChange={apply} aria-label="Harness">
          <TooltipGroup>
            {choices.map((choice) => (
              <DropdownMenuRadioItem key={choice.value} value={choice.value} disabled={choice.disabled} data-harness={choice.value}>
                <span className="flex min-w-0 flex-col">
                  <span className="truncate">{choice.label}</span>
                  {choice.hint === null ? null : <span className="truncate text-xs text-muted-foreground">{choice.hint}</span>}
                </span>
              </DropdownMenuRadioItem>
            ))}
          </TooltipGroup>
        </DropdownMenuRadioGroup>
      </DropdownMenuContent>
    </DropdownMenu>
  );
}
