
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

const snapshotOf = (row: BrowserProfileRecord): Record<string, unknown> => ({ name: row.name, description: row.description, mode: row.mode, patterns: [...row.patterns] });

const reasonOf = (error: unknown): string => (error instanceof Error ? error.message : String(error));

export async function listBrowserProfiles(host: IHost): Promise<{ readonly items: readonly BrowserProfileView[] }> {
  const rows = await host.withEnv((env) => env.uow.browserProfiles.list());
  return { items: rows.map(viewOf) };
}

export async function getBrowserProfile(host: IHost, idOrName: string): Promise<{ readonly profile: BrowserProfileView }> {
  const row = await host.withEnv(async (env) => (await env.uow.browserProfiles.get(idOrName)) ?? (await env.uow.browserProfiles.getByName(idOrName)));
  if (row === null) {
    throw new SessionNotFound(BrowserProfileErrorCode.NotFound, `no browser profile has the id or name '${idOrName}'`);
  }
  return { profile: viewOf(row) };
}

export type PutBrowserProfileInput = {
  readonly caller: AiCaller;
  readonly profileId?: string;
  readonly name: string;
  readonly description?: string;
  readonly mode: string;
  readonly patterns: readonly string[];
  readonly source?: VersionSource;
};

type WriteInput = Omit<PutBrowserProfileInput, "caller" | "source">;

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

export async function browserProfileStatuses(host: IHost, sessionId: string): Promise<readonly BrowserProfileStatus[]> {
  return await host.withEnv(async (env) => {
    const session = await env.uow.sessions.get(sessionId);
    return session === null ? [] : (await sessionBrowserRestriction(env, session)).statuses;
  });
}
