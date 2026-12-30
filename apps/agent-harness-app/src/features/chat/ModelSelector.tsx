import { FadeText } from "@/components/ui/fade-text";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { ChevronDownIcon } from "lucide-react";
import { useId, useMemo, useRef, useState } from "react";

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
import { HarnessSection, useHarnessPicker } from "./HarnessSelector";
import { harnessModelRows } from "./HarnessSelectorModel";
import { INHERIT_HARNESS } from "../sessions/HarnessChoices";
import { MODEL_PATH, getIn } from "../settings/TypeSettings";
import { carryEffort, chipGroups, effortLabel, entryOf, harnessEntries, isNonChatOffering, resolvedModel, shortName } from "./Models";
import { LABEL_HIDDEN, LabelTier } from "./ComposerCompact";
import { SETTLED, finished, picked, shownChoice } from "./ModelPick";
import type { Pick, PickStep } from "./ModelPick";
import { rememberComposerChoice } from "./NewSessionModelPrefs";
import { choiceOf, withChoice } from "./Settings";
import type { ModelChoice } from "./Settings";


export function ModelSelector({ sessionId, labels, draft, draftHarness, rememberChoice = true }: { sessionId: string | null; labels: Readonly<Record<string, string>> | undefined; draft?: DraftModel; draftHarness?: DraftHarness; rememberChoice?: boolean }) {
  const addressDescriptionId = useId();
  const client = useClient();
  const queries = useQueryClient();
  const offerings = useOfferings();
  const search = useRef<HTMLInputElement>(null);
  const [pick, setPick] = useState<Pick>(SETTLED);
  const pickRef = useRef<Pick>(SETTLED);
  const current = draft === undefined ? shownChoice(pick, choiceOf(labels)) : draft.value;
  const settings = useQuery({ queryKey: keys.sessions.settings(sessionId ?? ""), enabled: sessionId !== null, queryFn: () => client.sessions.settings.get({ sessionId: sessionId as string }), retry: false });
  const picker = useHarnessPicker({ sessionId, labels, draft: draftHarness, draftModel: draft, rememberChoice });
  const harness = picker.running;
  const onHarness = harness !== INHERIT_HARNESS;
  const harnessStatus = useHarnessStatus();
  const harnessModels = useHarnessModels(onHarness);
  const entries = useMemo(
    () => (onHarness ? harnessEntries(harnessModelRows((harnessModels.data?.harnesses ?? []).filter((row) => row.harnessId === harness), harnessStatus.data?.harnesses ?? [])) : (offerings.data ?? []).filter((offering) => !isNonChatOffering(offering)).map(entryOf)),
    [onHarness, harness, harnessModels.data, harnessStatus.data, offerings.data],
  );
  const groups = useMemo(() => chipGroups(entries), [entries]);
  const send = (choice: ModelChoice): void => {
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
    if (rememberChoice) {
      rememberComposerChoice(choice);
    }
    if (draft === undefined) {
      step(picked(pickRef.current, choice));
    } else {
      draft.onChange(choice);
    }
  };

  const inherited = onHarness || settings.data === undefined ? null : String(getIn(settings.data.settings.effective as never, MODEL_PATH) ?? "");
  const resolvedAddress = resolvedModel(current.model, inherited, entries);
  const textUnavailable = !onHarness && offerings.data?.some((offering) => offering.address === resolvedAddress && isNonChatOffering(offering));
  const modelAddress = textUnavailable ? "" : resolvedAddress;
  const entry = entries.find((one) => one.address === modelAddress);
  const effort = carryEffort(entry, current.reasoning);
  const name = modelAddress === "" ? "Choose a model" : entry === undefined ? modelAddress : shortName(entry, groups.find((one) => one.id === entry.groupId));
  const tip = effort === "" ? name : `${name} ${effortLabel(effort, onHarness)}`;
  return (
    <Popover>
      <Tip label={tip}>
        <PopoverTrigger render={<InputGroupButton aria-label="Choose model" aria-describedby={modelAddress === "" ? undefined : addressDescriptionId} />}>
          {modelAddress === "" ? <Mark name="" /> : <Mark name={entry?.groupName ?? modelAddress} icon={iconOf(entry, modelAddress)} />}
          <FadeText className={`max-w-[min(10rem,30cqw)] ${LABEL_HIDDEN[LabelTier.Primary]}`}>{name}</FadeText>
          {effort === "" ? null : <span className={`text-muted-foreground ${LABEL_HIDDEN[LabelTier.Primary]}`}>{effortLabel(effort, onHarness)}</span>}
          <ChevronDownIcon aria-hidden className={LABEL_HIDDEN[LabelTier.Primary]} />
        </PopoverTrigger>
      </Tip>
      <span id={addressDescriptionId} hidden>{modelAddress}{effort === "" ? "" : ` ${effortLabel(effort, onHarness)}`}</span>
      <PopoverContent side="top" align="end" initialFocus={search} className="w-[min(30rem,calc(100vw-2rem))] gap-0 overflow-hidden p-0">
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
