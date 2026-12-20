
import { SkillReferenceStatus } from "@agent-harness/core";
import { computerProfileRevision } from "@agent-harness/core/ComputerProfileRevision";
import type { ComputerAccessProfileMode } from "@agent-harness/core";
import type { ComputerProfileRestriction, ComputerRestrictionProfile } from "@agent-harness/core";
import type { ComputerProfileRecord } from "./records";

export type ComputerProfileName = { readonly name: string };

export type ComputerProfileStatus = ComputerProfileName & {
  readonly status: SkillReferenceStatus;
  readonly revision?: string;
};

type Layered = { readonly agent?: { readonly computer?: { readonly profile?: string } } } | null | undefined;

export function computerProfileName(agentLayer: Layered): readonly ComputerProfileName[] {
  const name = agentLayer?.agent?.computer?.profile;
  return name === undefined ? [] : [{ name }];
}

export function computerRecordRevision(record: ComputerProfileRecord): string {
  return computerProfileRevision({ ...record, mode: record.mode as ComputerAccessProfileMode });
}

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
