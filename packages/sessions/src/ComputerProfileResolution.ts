/**
 * Which computer access profiles are in force for a session (docs/COMPUTER.md): only the agent layer names one (no session type or
 * session layer yet), and nothing a request says is read. Pure: the caller looks the names up.
 */

import { SkillReferenceStatus } from "@agent-harness/core";
import { computerProfileRevision } from "@agent-harness/core/ComputerProfileRevision";
import type { ComputerAccessProfileMode } from "@agent-harness/core";
import type { ComputerProfileRestriction, ComputerRestrictionProfile } from "@agent-harness/core";
import type { ComputerProfileRecord } from "./records";

export type ComputerProfileName = { readonly name: string };

export type ComputerProfileStatus = ComputerProfileName & {
  /** `found`, or `missing` when no profile has the name now (it contributes nothing and blocks nothing). */
  readonly status: SkillReferenceStatus;
  readonly revision?: string;
};

type Layered = { readonly agent?: { readonly computer?: { readonly profile?: string } } } | null | undefined;

/** The profile name the agent layer sets, as a list of zero or one (the shape `resolveComputerRestriction` takes). */
export function computerProfileName(agentLayer: Layered): readonly ComputerProfileName[] {
  const name = agentLayer?.agent?.computer?.profile;
  return name === undefined ? [] : [{ name }];
}

/** The content revision of a stored profile (its mode is a string on the record). */
export function computerRecordRevision(record: ComputerProfileRecord): string {
  return computerProfileRevision({ ...record, mode: record.mode as ComputerAccessProfileMode });
}

/** The restriction the named profiles make (undefined: none found, open to any window), and what became of each name. */
export function resolveComputerRestriction(
  names: readonly ComputerProfileName[],
  lookup: (name: string) => ComputerProfileRecord | null,
): { readonly restriction: ComputerProfileRestriction | undefined; readonly statuses: readonly ComputerProfileStatus[] } {
  const profiles = new Map<string, ComputerRestrictionProfile>();
  const statuses = names.map((entry): ComputerProfileStatus => {
    const record = lookup(entry.name);
    if (record === null) {
      return { ...entry, status: SkillReferenceStatus.Missing };
    }
    const revision = computerRecordRevision(record);
    if (!profiles.has(record.id)) {
      profiles.set(record.id, { id: record.id, name: record.name, revision, mode: record.mode as ComputerRestrictionProfile["mode"], patterns: [...record.patterns] });
    }
    return { ...entry, status: SkillReferenceStatus.Found, revision };
  });
  return { restriction: profiles.size === 0 ? undefined : { profiles: [...profiles.values()] }, statuses };
}
