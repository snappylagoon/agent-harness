/**
 * The host's browser access profile methods (docs/BROWSER_PROFILES.md): `browser_profiles.list`, `get`, `put` and `delete`. A profile is a name, a
 * description, a mode (allow list or deny list) and domain patterns, host-wide rows of `browser_profiles`. Never shown to the model: only the host
 * applies a profile (slice 2). Each put records a `browser_profile` version and each delete a tombstone first, so a profile can be restored.
 */

import { AgentRole, AiErrorCode, BrowserAccessProfileMode, BrowserProfileErrorCode, browserProfileSlug } from "@agent-harness/core";
import { browserProfileRevision } from "@agent-harness/core/BrowserProfileRevision";
import type { AiCaller, VersionSource } from "@agent-harness/core";
import type { IVersionApplier } from "@agent-harness/kernel";
import { BROWSER_PROFILE_LIMITS, BrowserProfilePatternProblem, parseBrowserProfilePatterns } from "@agent-harness/protocol/BrowserAutomation";
import { agentLayerOf, browserProfileNames, newBrowserProfile, resolveBrowserRestriction } from "@agent-harness/sessions";
import type { BrowserProfileRecord, BrowserProfileStatus } from "@agent-harness/sessions";
import type { BrowserProfileRestriction } from "@agent-harness/core";
import type { SessionEnv } from "@agent-harness/sessions/services";
import { SessionConflict, SessionNotFound, SessionRefused } from "@agent-harness/sessions/services";

import type { IHost } from "../Host";
import { versionsOf } from "./Versions";

/** A profile as the methods answer it: the record, with its content revision and the times as ISO text. */
export type BrowserProfileView = {
  readonly id: string;
  readonly name: string;
  readonly description: string;
  readonly mode: BrowserAccessProfileMode;
  readonly patterns: readonly string[];
  readonly revision: string;
  readonly createdAt: string | null;
  readonly updatedAt: string | null;
};

const MODES: readonly string[] = Object.values(BrowserAccessProfileMode);

const viewOf = (row: BrowserProfileRecord): BrowserProfileView => {
  const mode = row.mode as BrowserAccessProfileMode;
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    mode,
    patterns: row.patterns,
    revision: browserProfileRevision({ name: row.name, description: row.description, mode, patterns: row.patterns }),
    createdAt: row.createdAt?.toISOString() ?? null,
    updatedAt: row.updatedAt?.toISOString() ?? null,
  };
};

/** The recorded content of a profile: what a restore writes back. */
const snapshotOf = (row: BrowserProfileRecord): Record<string, unknown> => ({ name: row.name, description: row.description, mode: row.mode, patterns: [...row.patterns] });

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

/** `browser_profiles.list`: every profile, by name. */
export async function listBrowserProfiles(host: IHost): Promise<{ readonly items: readonly BrowserProfileView[] }> {
  const rows = await host.withEnv((env) => env.uow.browserProfiles.list());
  return { items: rows.map(viewOf) };
}

/** `browser_profiles.get`: by id, or by name when no profile has that id; `browser_profile_not_found` otherwise. */
export async function getBrowserProfile(host: IHost, idOrName: string): Promise<{ readonly profile: BrowserProfileView }> {
  const row = await host.withEnv(async (env) => (await env.uow.browserProfiles.get(idOrName)) ?? (await env.uow.browserProfiles.getByName(idOrName)));
  if (row === null) {
    throw new SessionNotFound(BrowserProfileErrorCode.NotFound, `no browser profile has the id or name '${idOrName}'`);
  }
  return { profile: viewOf(row) };
}

export type PutBrowserProfileInput = {
  readonly caller: AiCaller;
  /** The profile to replace (its id); left out, the id is the slug of the name. */
  readonly profileId?: string;
  readonly name: string;
  readonly description?: string;
  readonly mode: string;
  readonly patterns: readonly string[];
  readonly source?: VersionSource;
};

type WriteInput = Omit<PutBrowserProfileInput, "caller" | "source">;

/** Validate and store one profile (no history): the write path of `put` and of a restore. */
async function writeBrowserProfile(host: IHost, input: WriteInput): Promise<BrowserProfileRecord> {
  const name = input.name.trim();
  const id = input.profileId ?? browserProfileSlug(name);
  if (name === "" || name.length > BROWSER_PROFILE_LIMITS.nameChars || id === "") {
    throw new SessionRefused("invalid_input", `a profile needs a name of 1 to ${BROWSER_PROFILE_LIMITS.nameChars} characters with a letter or a digit`);
  }
  const description = input.description ?? "";
  if (description.length > BROWSER_PROFILE_LIMITS.descriptionChars) {
    throw new SessionRefused("invalid_input", `a description is at most ${BROWSER_PROFILE_LIMITS.descriptionChars} characters`);
  }
  if (!MODES.includes(input.mode)) {
    throw new SessionRefused("invalid_input", `a profile's mode is one of ${MODES.join(", ")}`);
  }
  const parsed = parseBrowserProfilePatterns(input.patterns);
  if (!parsed.ok) {
    const what = parsed.problem === BrowserProfilePatternProblem.TooMany ? `a profile has at most ${BROWSER_PROFILE_LIMITS.patterns} patterns` : `'${parsed.pattern}' is ${parsed.problem}: a pattern is a host or *.host (no scheme, port, path, IP address or bare *)`;
    throw new SessionRefused(BrowserProfileErrorCode.InvalidPattern, what, { problem: parsed.problem });
  }
  return await host.withEnv(async (env) => {
    const taken = await env.uow.browserProfiles.getByName(name);
    if (taken !== null && taken.id !== id) {
      throw new SessionConflict(BrowserProfileErrorCode.NameTaken, `a browser profile named '${name}' exists`);
    }
    return await env.uow.browserProfiles.put(newBrowserProfile({ id, name, description, mode: input.mode as BrowserAccessProfileMode, patterns: parsed.patterns }));
  });
}

/** `browser_profiles.put`: create or replace one profile, then record its version (a history that cannot be written is logged, not a refusal: the write stands). */
export async function putBrowserProfile(host: IHost, input: PutBrowserProfileInput): Promise<{ readonly profile: BrowserProfileView }> {
  const row = await writeBrowserProfile(host, input);
  const recorder = versionsOf(host);
  if (recorder?.enabled === true) {
    try {
      await recorder.recordFull("browser_profile", row.id, snapshotOf(row), { author: input.caller.id ?? null, source: input.source ?? "api", parentVersion: recorder.latestOf("browser_profile", row.id) });
    } catch (error) {
      console.warn(`browser profile history could not record '${row.id}': ${reasonOf(error)}`);
    }
  }
  return { profile: viewOf(row) };
}

/**
 * `browser_profiles.delete`: remove a profile. The history records first (the current content when it is not recorded yet, then a tombstone); a store that
 * is kept and fails refuses the delete (`version_record_failed`) and the profile stays. A profile that is not there is `browser_profile_not_found`.
 */
export async function deleteBrowserProfile(host: IHost, profileId: string, caller?: AiCaller): Promise<{ readonly removed: boolean }> {
  const row = await host.withEnv((env) => env.uow.browserProfiles.get(profileId));
  if (row === null) {
    throw new SessionNotFound(BrowserProfileErrorCode.NotFound, `no browser profile has the id '${profileId}'`);
  }
  const recorder = versionsOf(host);
  if (recorder?.enabled === true) {
    try {
      await recorder.recordFull("browser_profile", row.id, snapshotOf(row), { author: null, source: "system" });
      await recorder.recordFull("browser_profile", row.id, null, { author: caller?.id ?? null, source: "api" });
    } catch (error) {
      throw new SessionRefused(AiErrorCode.VersionRecordFailed, `the history could not record the delete of '${row.id}', so nothing was deleted: ${reasonOf(error)}`);
    }
  }
  const removed = await host.withEnv((env) => env.uow.browserProfiles.delete(row.id));
  return { removed };
}

/**
 * The applier of the history (kind `browser_profile`, key the profile id): a restore writes the content back through the normal write path, so the
 * checks run again (an invalid pattern or a name another profile holds refuses and nothing is written); restoring a tombstone deletes the profile.
 */
export function browserProfilesApplier(host: IHost): IVersionApplier {
  return {
    tombstones: true,
    async apply(key, content): Promise<void> {
      if (content === null) {
        await host.withEnv((env) => env.uow.browserProfiles.delete(key));
        return;
      }
      const patterns = Array.isArray(content["patterns"]) ? content["patterns"].map(String) : [];
      await writeBrowserProfile(host, { profileId: key, name: String(content["name"] ?? ""), description: String(content["description"] ?? ""), mode: String(content["mode"] ?? ""), patterns });
    },
  };
}

/**
 * The restriction the profiles named by a session's three layers (its type's settings, its bound agent, its own settings) make together, and what became
 * of each name (`missing`: no profile has it now, so that layer adds nothing). Host-side only: the result is handed to the browser tools as a trusted
 * input, never shown to the model. A lookup that fails is reported to `onError` and counts as missing, so a turn never breaks on it.
 */
export async function sessionBrowserRestriction(
  env: SessionEnv,
  session: { readonly id: string; readonly sessionType: string },
  onError?: (name: string, error: unknown) => void,
): Promise<{ readonly restriction: BrowserProfileRestriction | undefined; readonly statuses: readonly BrowserProfileStatus[] }> {
  const [type, own, binding] = await Promise.all([
    env.uow.sessionTypes.latestSettings(session.sessionType),
    env.uow.sessionSettings.latest(session.id),
    env.uow.sessionAgents.active(session.id, AgentRole.Primary),
  ]);
  const names = browserProfileNames(type?.config, agentLayerOf(binding), own?.config);
  const found = new Map<string, BrowserProfileRecord | null>();
  for (const { name } of names) {
    if (found.has(name)) continue;
    try {
      found.set(name, await env.uow.browserProfiles.getByName(name));
    } catch (error) {
      onError?.(name, error);
      found.set(name, null);
    }
  }
  return resolveBrowserRestriction(names, (name) => found.get(name) ?? null);
}

/** The status of every browser profile name a session's layers set (`found` or `missing`), for the missing-name warning. */
export async function browserProfileStatuses(host: IHost, sessionId: string): Promise<readonly BrowserProfileStatus[]> {
  return await host.withEnv(async (env) => {
    const session = await env.uow.sessions.get(sessionId);
    return session === null ? [] : (await sessionBrowserRestriction(env, session)).statuses;
  });
}
