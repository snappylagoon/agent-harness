import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDownIcon } from "lucide-react";
import { useMemo, useRef, useState } from "react";

import { InputGroupButton } from "@/components/ui/input-group";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { useClient } from "../../client/ClientProvider";
import { keys } from "../../client/Query";
import { notifyError } from "../../lib/Toast";
import { Tip } from "../sidebar/Tip";
import { Mark, ModelList } from "../models/ModelPicker";
import { iconOf } from "../models/AiIcons";
import { useOfferings } from "../models/Offerings";
import type { DraftHarness, DraftModel } from "../models/Offerings";
import { useHarnessModels } from "../models/UseHarnessModels";
import { useHarnessStatus } from "../settings/UseHarnessStatus";
import { DefaultMark } from "@/components/ui/default-mark";
import { HarnessSection, useHarnessPicker } from "./HarnessSelector";
import { harnessLabel, harnessModelRows, modelButtonTip } from "./HarnessSelectorModel";
import { INHERIT_HARNESS } from "../sessions/HarnessChoices";
import { MODEL_PATH, getIn } from "../settings/TypeSettings";
import { carryEffort, chipGroups, effortLabel, entryOf, harnessEntries, resolvedModel, shortName } from "./Models";
import { LABEL_HIDDEN, LabelTier } from "./ComposerCompact";
import { SETTLED, finished, picked, shownChoice } from "./ModelPick";
import type { Pick, PickStep } from "./ModelPick";
import { choiceOf, withChoice } from "./Settings";
import type { ModelChoice } from "./Settings";

// The Model Selector: a popover from the composer footer around the `ModelPicker` list (search, filter chips, models grouped by maker, Ctrl+1 to Ctrl+4) with, pinned
// under the list, the Harness section (HarnessSelector.tsx) and the reasoning level of the chosen model. The picker answers an address; this wrapper composes the choice `{model, reasoning}`, kept as the session labels
// `model` and `reasoning` (so any client sees it), and the chat sends both as the setting of every turn it starts (`turnSettings`).

export function ModelSelector({ sessionId, labels, draft, draftHarness }: { sessionId: string | null; labels: Readonly<Record<string, string>> | undefined; draft?: DraftModel; draftHarness?: DraftHarness }) {
  const client = useClient();
  const queries = useQueryClient();
  const offerings = useOfferings();
  const search = useRef<HTMLInputElement>(null);
  // The choice being saved (see ModelPick.ts): the button shows the newest pick, and a pick made while one is in flight waits and goes after it.
  const [pick, setPick] = useState<Pick>(SETTLED);
  const pickRef = useRef<Pick>(SETTLED);
  const current = draft === undefined ? shownChoice(pick, choiceOf(labels)) : draft.value;
  // the session's own settings (the cache entry the permission selector and the settings dialog share) say which model a message without a choice runs on, and which harness runs
  const settings = useQuery({ queryKey: keys.sessions.settings(sessionId ?? ""), enabled: sessionId !== null, queryFn: () => client.sessions.settings.get({ sessionId: sessionId as string }), retry: false });
  // a session on a subscription harness lists that harness's models as one group; the default loop lists the gateway offerings, as before
  const picker = useHarnessPicker({ sessionId, labels, draft: draftHarness, draftModel: draft });
  const harness = picker.running;
  const onHarness = harness !== INHERIT_HARNESS;
  const harnessStatus = useHarnessStatus();
  const harnessModels = useHarnessModels(onHarness);
  const entries = useMemo(
    () => (onHarness ? harnessEntries(harnessModelRows((harnessModels.data?.harnesses ?? []).filter((row) => row.harnessId === harness), harnessStatus.data?.harnesses ?? [])) : (offerings.data ?? []).map(entryOf)),
    [onHarness, harness, harnessModels.data, harnessStatus.data, offerings.data],
  );
  const groups = useMemo(() => chipGroups(entries), [entries]);
  const send = (choice: ModelChoice): void => {
    // the labels the save builds on are the session's (the newest the screen has); a pick waiting behind this one is sent when this one ends
    choose.mutate(choice, {
      onSettled: () => step(finished(pickRef.current)),
    });
  };
  const step = (next: PickStep): void => {
    pickRef.current = next.state;
    setPick(next.state);
    if (next.send !== null) {
      send(next.send);
    }
  };
  const choose = useMutation({
    mutationFn: (choice: ModelChoice) => (sessionId === null ? Promise.resolve(null) : client.sessions.update({ sessionId, labels: withChoice(labels, choice) })),
    onSuccess: () => queries.invalidateQueries({ queryKey: keys.sessions.all }),
    onError: notifyError,
  });
  const apply = (choice: ModelChoice): void => {
    if (draft === undefined) {
      step(picked(pickRef.current, choice));
    } else {
      draft.onChange(choice);
    }
  };

  const inherited = onHarness || settings.data === undefined ? null : String(getIn(settings.data.settings.effective as never, MODEL_PATH) ?? "");
  const modelAddress = resolvedModel(current.model, inherited, entries);
  const entry = entries.find((one) => one.address === modelAddress);
  const effort = carryEffort(entry, current.reasoning);
  const name = modelAddress === "" ? "Choose a model" : entry === undefined ? modelAddress : shortName(entry, groups.find((one) => one.id === entry.groupId));
  // what the icon-only button says when the name is hidden: the model and its reasoning level
  const tip = modelButtonTip(effort === "" ? name : `${name} ${effortLabel(effort)}`, harness, picker.wires);
  const harnessShown = harnessLabel(harness, picker.wires);
  return (
    <Popover>
      <Tip label={tip}>
        <PopoverTrigger render={<InputGroupButton aria-label="Choose model" />}>
          {modelAddress === "" ? <Mark name="" /> : <Mark name={entry?.groupName ?? modelAddress} icon={iconOf(entry, modelAddress)} />}
          <span className={`max-w-[min(10rem,30cqw)] truncate ${LABEL_HIDDEN[LabelTier.Primary]}`}>{name}</span>
          {effort === "" ? null : <span className={`text-muted-foreground ${LABEL_HIDDEN[LabelTier.Primary]}`}>{effortLabel(effort)}</span>}
          <span data-slot="harness-suffix" className={`flex min-w-0 items-center gap-1 text-muted-foreground ${LABEL_HIDDEN[LabelTier.Primary]}`}>
            <span aria-hidden>·</span>
            <span className="max-w-[min(6rem,18cqw)] truncate">{harnessShown.name}</span>
            {harnessShown.isDefault ? <DefaultMark /> : null}
          </span>
          <ChevronDownIcon aria-hidden className={LABEL_HIDDEN[LabelTier.Primary]} />
        </PopoverTrigger>
      </Tip>
      <PopoverContent side="top" align="start" initialFocus={search} className="w-[min(30rem,calc(100vw-2rem))] gap-0 overflow-hidden p-0">
        <ModelList
          input={search}
          entries={entries}
          value={modelAddress}
          onChoose={(address) => apply({ model: address, reasoning: carryEffort(entries.find((one) => one.address === address), current.reasoning) })}
          pinned={<HarnessSection picker={picker} />}
          reasoning={{ value: current.reasoning, onChange: (level) => apply({ model: current.model, reasoning: level }) }}
        />
      </PopoverContent>
    </Popover>
  );
}
