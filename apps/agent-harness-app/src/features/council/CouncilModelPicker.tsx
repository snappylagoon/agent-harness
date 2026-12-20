import { skipToken, useQuery } from "@tanstack/react-query";
import { HARNESS_IDS } from "@agent-harness/core/Harnesses";
import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { AiReasoningEffortSchema, localReasoningChoice } from "@agent-harness/core/ModelSelection";
import { MemberKind, type Member } from "@agent-harness/plugin-council/Ui";

import { useClient } from "../../client/ClientProvider";
import { HarnessSection } from "../chat/HarnessSelector";
import { composerHarnessChoices, harnessModelRows } from "../chat/HarnessSelectorModel";
import { entryOf, harnessEntries, isNonChatOffering, type ModelEntry } from "../chat/Models";
import { ModelPicker } from "../models/ModelPicker";
import { useOfferings } from "../models/Offerings";
import { useHarnessModels } from "../models/UseHarnessModels";
import { INHERIT_HARNESS } from "../sessions/HarnessChoices";
import { useHarnessStatus } from "../settings/UseHarnessStatus";

function supportedEffort(entry: ModelEntry | undefined, effort: Member["reasoning"]) {
  const local = localReasoningChoice(effort ?? "");
  if (effort !== undefined && entry?.efforts.includes(effort)) return effort;
  return entry?.efforts.includes(local) ? AiReasoningEffortSchema.safeParse(local).data : undefined;
}

export function CouncilModelPicker({ member, onChange, disabled, chatModel, defaultLabel }: {
  readonly member: Member;
  readonly onChange: (member: Member) => void;
  readonly disabled: boolean;
  readonly chatModel: string;
  readonly defaultLabel: string;
}) {
  const client = useClient();
  const agentId = member.kind === MemberKind.Agent ? member.agentId : null;
  const agent = useQuery({
    queryKey: ["agents", "get", agentId],
    queryFn: agentId === null ? skipToken : async () => (await client.agents.get({ agentId })).agent.definition,
    retry: false,
  }).data;
  const harness = member.harness ?? HARNESS_NAME;
  const selectedHarness = harness === HARNESS_NAME ? INHERIT_HARNESS : harness;
  const wires = useHarnessStatus().data?.harnesses ?? [];
  const nativeModels = useHarnessModels(true).data?.harnesses ?? [];
  const offerings = useOfferings().data ?? [];
  const modelsFor = (id: typeof harness) => id === HARNESS_NAME
    ? offerings.filter((offering) => !isNonChatOffering(offering)).map(entryOf)
    : harnessEntries(harnessModelRows(nativeModels.filter((row) => row.harnessId === id), wires));
  const defaultFor = (id: typeof harness) => {
    if (agentId !== null && typeof agent?.["model"] === "string" && agent["model"] !== "") return agent["model"];
    if (id === HARNESS_NAME) return agentId === null ? chatModel : "";
    return nativeModels.find((row) => row.harnessId === id)?.models.find((model) => model.isDefault)?.id ?? "";
  };
  const entries = modelsFor(harness);
  const defaultAddress = defaultFor(harness);
  const inheritedEffort = member.model ? "" : AiReasoningEffortSchema.safeParse(agent?.["reasoning"]).data ?? "";
  const apply = (id: typeof harness, model: string, reasoning?: Member["reasoning"]) => {
    onChange(member.kind === MemberKind.Agent
      ? { ...member, harness: id, model: model || undefined, reasoning }
      : { ...member, harness: id, model, reasoning });
  };

  return <ModelPicker ariaLabel="Model" variant="popover" entries={entries}
    emptyLabel={agentId !== null ? "Agent default" : harness === HARNESS_NAME ? defaultLabel : "Harness default"}
    value={member.model ?? ""} {...(defaultAddress === "" ? {} : { defaultAddress })} disabled={disabled}
    onChange={(model) => {
      if (model !== "" && model === member.model) return;
      apply(harness, model, model === "" ? undefined : supportedEffort(entries.find((entry) => entry.address === model), member.reasoning));
    }}
    reasoning={{
      value: member.reasoning ?? inheritedEffort,
      onChange: (level) => {
        const parsed = AiReasoningEffortSchema.safeParse(level);
        if (parsed.success) apply(harness, member.model ?? "", parsed.data);
      },
      ...(member.reasoning === undefined ? {} : { onReset: () => apply(harness, member.model ?? "") }),
    }}
    pinned={<HarnessSection picker={{
      chosen: selectedHarness, running: selectedHarness, wires,
      choices: composerHarnessChoices(wires, selectedHarness || null),
      apply: (next) => {
        const id = next === INHERIT_HARNESS ? HARNESS_NAME : HARNESS_IDS.find((candidate) => candidate === next);
        if (id === undefined || id === harness) return;
        const offered = modelsFor(id);
        const model = offered.some((entry) => entry.address === member.model) ? member.model ?? "" : "";
        const entry = offered.find((candidate) => candidate.address === (model || defaultFor(id)));
        apply(id, model, supportedEffort(entry, member.reasoning));
      },
    }} />}
  />;
}
