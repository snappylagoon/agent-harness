/**
 * Which browser access profiles are in force for a session (docs/BROWSER_PROFILES.md): every layer of the ladder (session type, agent,
 * session) may name one, and all of them apply together. A layer only narrows: none removes another's profile, and nothing a request
 * says is read. Pure: the caller looks the names up.
 */

import { SkillReferenceStatus } from "@agent-harness/core";
import { browserProfileRevision } from "@agent-harness/core/BrowserProfileRevision";
import type { BrowserAccessProfileMode } from "@agent-harness/core";
import type { BrowserProfileRestriction, BrowserRestrictionProfile } from "@agent-harness/core";
import type { BrowserProfileRecord, SessionConfig } from "./records";

/** The layers that can name a profile, in ladder order. */
export const BrowserProfileLayer = { Type: "type", Agent: "agent", Session: "session" } as const;
export type BrowserProfileLayer = (typeof BrowserProfileLayer)[keyof typeof BrowserProfileLayer];

export type BrowserProfileName = { readonly layer: BrowserProfileLayer; readonly name: string };

export type BrowserProfileStatus = BrowserProfileName & {
  /** `found`, or `missing` when no profile has the name now (it contributes nothing and blocks nothing). */
  readonly status: SkillReferenceStatus;
  readonly revision?: string;
};

type Layered = { readonly agent?: { readonly browser?: { readonly profile?: string } } } | null | undefined;

/** The profile name each layer sets, in ladder order (type, agent, session). A layer with none is left out. */
export function browserProfileNames(type: Pick<SessionConfig, "agent"> | null | undefined, agentLayer: Layered, session: Layered): readonly BrowserProfileName[] {
  const layers: readonly [BrowserProfileLayer, Layered][] = [[BrowserProfileLayer.Type, type], [BrowserProfileLayer.Agent, agentLayer], [BrowserProfileLayer.Session, session]];
  return layers.flatMap(([layer, config]) => {
    const name = config?.agent?.browser?.profile;
    return name === undefined ? [] : [{ layer, name }];
  });
}

/** The content revision of a stored profile (its mode is a string on the record). */
export function browserRecordRevision(record: BrowserProfileRecord): string {
  return browserProfileRevision({ ...record, mode: record.mode as BrowserAccessProfileMode });
}

/** The restriction the named profiles make (undefined: none found, open to any public site), and what became of each name. */
export function resolveBrowserRestriction(
  names: readonly BrowserProfileName[],
  lookup: (name: string) => BrowserProfileRecord | null,
): { readonly restriction: BrowserProfileRestriction | undefined; readonly statuses: readonly BrowserProfileStatus[] } {
  const profiles = new Map<string, BrowserRestrictionProfile>();
  const statuses = names.map((entry): BrowserProfileStatus => {
    const record = lookup(entry.name);
    if (record === null) {
      return { ...entry, status: SkillReferenceStatus.Missing };
    }
    const revision = browserRecordRevision(record);
    if (!profiles.has(record.id)) {
      profiles.set(record.id, { id: record.id, name: record.name, revision, mode: record.mode as BrowserRestrictionProfile["mode"], patterns: [...record.patterns] });
    }
    return { ...entry, status: SkillReferenceStatus.Found, revision };
  });
  return { restriction: profiles.size === 0 ? undefined : { profiles: [...profiles.values()] }, statuses };
}
