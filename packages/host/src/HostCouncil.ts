import type { CouncilReference } from "@agent-harness/plugin-council";

/** The session shape the Council conversation predicate reads. */
export type HostCouncilSession = {
  readonly sessionType: string;
  readonly labels: Readonly<Record<string, string>>;
  readonly parentSessionId?: string | null;
};

/** A personality prompt parsed from the personality collection. */
export type HostPersonalityPrompt = {
  readonly name: string;
  readonly text: string;
};

export type HostCouncilMemberKind = { readonly Model: "model"; readonly Agent: "agent" };
export type HostCouncilMemberStatus = {
  readonly Pending: "pending";
  readonly Completed: "completed";
  readonly Failed: "failed";
  readonly TimedOut: "timed_out";
  readonly Canceled: "canceled";
};
export type HostCouncilMemberIsolation = { readonly Worktree: "worktree"; readonly Shared: "shared" };

/**
 * Narrow host-owned capability over the Council plugin: conversation identity,
 * member tool and status values, reference parsing, and the personality store
 * the host seeds and reads. The composition root wires the concrete plugin
 * values once, so host modules never import plugin-council.
 */
export type HostCouncil = {
  readonly id: string;
  readonly sessionType: string;
  readonly contextLimit: number;
  readonly memberKind: HostCouncilMemberKind;
  readonly memberStatus: HostCouncilMemberStatus;
  readonly memberIsolation: HostCouncilMemberIsolation;
  readonly isConversation: (session: HostCouncilSession) => boolean;
  /** The tools a read-only member keeps, or null for the full Assistant toolset. */
  readonly memberTools: (readOnly: boolean) => readonly string[] | null;
  /** Parse one stored Council reference; null when it is not a valid reference. */
  readonly referenceOf: (value: unknown) => CouncilReference | null;
  readonly personalities: {
    readonly id: string;
    readonly collection: { readonly Prompts: string; readonly Assignments: string };
    readonly seeds: readonly { readonly id: string; readonly name: string; readonly text: string }[];
    /** Parse and validate one stored personality prompt. */
    readonly promptOf: (data: unknown) => HostPersonalityPrompt;
    /** Choose the active personality: explicit, then assignment, then the agent definition. */
    readonly selected: (
      explicit: string | null | undefined,
      assignment: string | null | undefined,
      definition: string | undefined,
    ) => string | null;
  };
};
