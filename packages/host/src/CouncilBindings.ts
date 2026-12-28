import {
  COUNCIL_CONTEXT_LIMIT,
  COUNCIL_ID,
  COUNCIL_SESSION_TYPE,
  MemberIsolation,
  MemberKind,
  MemberStatus,
  PERSONALITIES_ID,
  PERSONALITY_SEEDS,
  PersonalityCollection,
  councilMemberTools,
  isCouncilConversation,
  personalityPromptSchema,
  referenceSchema,
  selectedPersonality,
} from "@agent-harness/plugin-council";

import type { HostCouncil } from "./HostCouncil";

/**
 * The host composition root of the Council plugin: the one host runtime module
 * that wires the concrete plugin-council identities, member values, reference
 * schema and personality store into the narrow {@link HostCouncil} contract.
 * The host reads Council's mounted services through the kernel context, so a
 * lazily loaded, reloaded or bundled Council keeps its own identity.
 */
export const hostCouncil = {
  id: COUNCIL_ID,
  sessionType: COUNCIL_SESSION_TYPE,
  contextLimit: COUNCIL_CONTEXT_LIMIT,
  memberKind: MemberKind,
  memberStatus: MemberStatus,
  memberIsolation: MemberIsolation,
  isConversation: isCouncilConversation,
  memberTools: councilMemberTools,
  referenceOf: (value: unknown) => {
    const parsed = referenceSchema.safeParse(value);
    return parsed.success ? parsed.data : null;
  },
  personalities: {
    id: PERSONALITIES_ID,
    collection: PersonalityCollection,
    seeds: PERSONALITY_SEEDS,
    promptOf: (data: unknown) => personalityPromptSchema.parse(data),
    selected: selectedPersonality,
  },
} satisfies HostCouncil;
