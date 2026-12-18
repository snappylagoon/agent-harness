/**
 * The host's computer access profile methods (docs/COMPUTER.md): `computer_profiles.list`, `get`, `put` and `delete`. A profile is a name, a
 * description, a mode (allow list or deny list) and window patterns (`process:` or `title:`), host-wide rows of `computer_profiles`. Never shown to
 * the model: only the host applies a profile, at attach. Each put records a `computer_profile` version and each delete a tombstone first.
 */

import { AgentRole, AiErrorCode, ComputerAccessProfileMode, ComputerProfileErrorCode, computerProfileSlug, COMPUTER_PROFILE_LIMITS, ComputerProfilePatternProblem, parseComputerProfilePatterns } from "@agent-harness/core";
import { computerProfileRevision } from "@agent-harness/core/ComputerProfileRevision";
import type { AiCaller, VersionSource } from "@agent-harness/core";
import type { IVersionApplier } from "@agent-harness/kernel";
import { agentLayerOf, computerProfileName, newComputerProfile, resolveComputerRestriction } from "@agent-harness/sessions";
import type { ComputerProfileRecord, ComputerProfileStatus } from "@agent-harness/sessions";
import type { ComputerProfileRestriction } from "@agent-harness/core";
import type { SessionEnv } from "@agent-harness/sessions/services";
import { SessionConflict, SessionNotFound, SessionRefused } from "@agent-harness/sessions/services";

import type { IHost } from "../Host";
import { versionsOf } from "./Versions";

/** A profile as the methods answer it: the record, with its content revision and the times as ISO text. */
export type ComputerProfileView = {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly mode: ComputerAccessProfileMode;
  readonly patterns: readonly string[];
  readonly revision: string;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
};

const MODES: readonly string[] = Object.values(ComputerAccessProfileMode);

const viewOf = (row: ComputerProfileRecord): ComputerProfileView => {
  const mode = row.mode as ComputerAccessProfileMode;
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    mode,
    patterns: row.patterns,
    revision: computerProfileRevision({ name: row.name, description: row.description, mode, patterns: row.patterns }),
    createdAt: row.createdAt?.toISOString() ?? null,
    updatedAt: row.updatedAt?.toISOString() ?? null,
  };
};

/** The recorded content of a profile: what a restore writes back. */
const snapshotOf = (row: ComputerProfileRecord): Record<string, unknown> => ({ name: row.name, description: row.description, mode: row.mode, patterns: [...row.patterns] });

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** `computer_profiles.list`: every profile, by name. */
export async function listComputerProfiles(host: IHost): Promise<{ readonly items: readonly ComputerProfileView[] }> {
  const rows = await host.withEnv((env) => env.uow.computerProfiles.list());
  return { items: rows.map(viewOf) };
}

/** `computer_profiles.get`: by id, or by name when no profile has that id; `computer_profile_not_found` otherwise. */
export async function getComputerProfile(host: IHost, idOrName: string): Promise<{ readonly profile: ComputerProfileView }> {
  const row = await host.withEnv(async (env) => (await env.uow.computerProfiles.get(idOrName)) ?? (await env.uow.computerProfiles.getByName(idOrName)));
  if (row === null) {
    throw new SessionNotFound(ComputerProfileErrorCode.NotFound, `no computer profile has the id or name '${idOrName}'`);
  }
  return { profile: viewOf(row) };
}

export type PutComputerProfileInput = {
  readonly caller: AiCaller;
  /** The profile to replace (its id); left out, the id is the slug of the name. */
  readonly profileId?: string;
  readonly name: string;
  readonly description?: string;
  readonly mode: string;
  readonly patterns: readonly string[];
  readonly source?: VersionSource;
};

type WriteInput = Omit<PutComputerProfileInput, "caller" | "source">;

/** Validate and store one profile (no history): the write path of `put` and of a restore. */
async function writeComputerProfile(host: IHost, input: WriteInput): Promise<ComputerProfileRecord> {
  const name = input.name.trim();
  const id = input.profileId ?? computerProfileSlug(name);
  if (name === "" || name.length > COMPUTER_PROFILE_LIMITS.nameChars || id === "") {
    throw new SessionRefused("invalid_input", `a profile needs a name of 1 to ${COMPUTER_PROFILE_LIMITS.nameChars} characters with a letter or a digit`);
  }
  const description = input.description ?? "";
  if (description.length > COMPUTER_PROFILE_LIMITS.descriptionChars) {
    throw new SessionRefused("invalid_input", `a description is at most ${COMPUTER_PROFILE_LIMITS.descriptionChars} characters`);
  }
  if (!MODES.includes(input.mode)) {
    throw new SessionRefused("invalid_input", `a profile's mode is one of ${MODES.join(", ")}`);
  }
  const parsed = parseComputerProfilePatterns(input.patterns);
  if (!parsed.ok) {
    const what = parsed.problem === ComputerProfilePatternProblem.TooMany ? `a profile has at most ${COMPUTER_PROFILE_LIMITS.patterns} patterns` : `'${parsed.pattern}' is ${parsed.problem}: a pattern is process:<file name> or title:<glob> (a title needs a character other than *)`;
    throw new SessionRefused(ComputerProfileErrorCode.InvalidPattern, what, { problem: parsed.problem });
  }
  return await host.withEnv(async (env) => {
    const taken = await env.uow.computerProfiles.getByName(name);
    if (taken !== null && taken.id !== id) {
      throw new SessionConflict(ComputerProfileErrorCode.NameTaken, `a computer profile named '${name}' exists`);
    }
    return await env.uow.computerProfiles.put(newComputerProfile({ id, name, description, mode: input.mode as ComputerAccessProfileMode, patterns: parsed.patterns }));
  });
}

/** `computer_profiles.put`: create or replace one profile, then record its version (a history that cannot be written is logged, not a refusal: the write stands). */
export async function putComputerProfile(host: IHost, input: PutComputerProfileInput): Promise<{ readonly profile: ComputerProfileView }> {
  const row = await writeComputerProfile(host, input);
  const recorder = versionsOf(host);
  if (recorder?.enabled === true) {
    try {
      await recorder.recordFull("computer_profile", row.id, snapshotOf(row), { author: input.caller.id ?? null, source: input.source ?? "api", parentVersion: recorder.latestOf("computer_profile", row.id) });
    } catch (error) {
      console.warn(`computer profile history could not record '${row.id}': ${reasonOf(error)}`);
    }
  }
  return { profile: viewOf(row) };
}

/**
 * `computer_profiles.delete`: remove a profile. The history records first (the current content when it is not recorded yet, then a tombstone); a store that
 * is kept and fails refuses the delete (`version_record_failed`) and the profile stays. A profile that is not there is `computer_profile_not_found`.
 */
export async function deleteComputerProfile(host: IHost, profileId: string, caller?: AiCaller): Promise<{ readonly removed: boolean }> {
  const row = await host.withEnv((env) => env.uow.computerProfiles.get(profileId));
  if (row === null) {
    throw new SessionNotFound(ComputerProfileErrorCode.NotFound, `no computer profile has the id '${profileId}'`);
  }
  const recorder = versionsOf(host);
  if (recorder?.enabled === true) {
    try {
      await recorder.recordFull("computer_profile", row.id, snapshotOf(row), { author: null, source: "system" });
      await recorder.recordFull("computer_profile", row.id, null, { author: caller?.id ?? null, source: "api" });
    } catch (error) {
      throw new SessionRefused(AiErrorCode.VersionRecordFailed, `the history could not record the delete of '${row.id}', so nothing was deleted: ${reasonOf(error)}`);
    }
  }
  const removed = await host.withEnv((env) => env.uow.computerProfiles.delete(row.id));
  return { removed };
}

/**
 * The applier of the history (kind `computer_profile`, key the profile id): a restore writes the content back through the normal write path, so the
 * checks run again (an invalid pattern or a name another profile holds refuses and nothing is written); restoring a tombstone deletes the profile.
 */
export function computerProfilesApplier(host: IHost): IVersionApplier {
  return {
    tombstones: true,
    async apply(key, content): Promise<void> {
      if (content === null) {
        await host.withEnv((env) => env.uow.computerProfiles.delete(key));
        return;
      }
      const patterns = Array.isArray(content["patterns"]) ? content["patterns"].map(String) : [];
      await writeComputerProfile(host, { profileId: key, name: String(content["name"] ?? ""), description: String(content["description"] ?? ""), mode: String(content["mode"] ?? ""), patterns });
    },
  };
}

/**
 * The restriction the profile the session's bound agent names makes (only the agent layer names one), and what became of the name (`missing`: no
 * profile has it now, so it adds nothing). Host-side only: handed to the computer port as a trusted input, never shown to the model. A lookup that
 * fails is reported to `onError` and counts as missing, so a turn never breaks on it.
 */
export async function sessionComputerRestriction(
  env: SessionEnv,
  session: { readonly id: string },
  onError?: (name: string, error: unknown) => void,
): Promise<{ readonly restriction: ComputerProfileRestriction | undefined; readonly statuses: readonly ComputerProfileStatus[] }> {
  const binding = await env.uow.sessionAgents.active(session.id, AgentRole.Primary);
  const names = computerProfileName(agentLayerOf(binding));
  const found = new Map<string, ComputerProfileRecord | null>();
  for (const { name } of names) {
    try {
      found.set(name, await env.uow.computerProfiles.getByName(name));
    } catch (error) {
      onError?.(name, error);
      found.set(name, null);
    }
  }
  return resolveComputerRestriction(names, (name) => found.get(name) ?? null);
}

/** The status of every computer profile name a session's layers set (`found` or `missing`), for the missing-name warning. */
export async function computerProfileStatuses(host: IHost, sessionId: string): Promise<readonly ComputerProfileStatus[]> {
  return await host.withEnv(async (env) => {
    const session = await env.uow.sessions.get(sessionId);
    return session === null ? [] : (await sessionComputerRestriction(env, session)).statuses;
  });
}
