import { afterAll, describe, expect, test } from "bun:test";

import { EventType } from "@agent-harness/event-bus";
import { AiErrorCode, ComputerAccessProfileMode, ComputerProfileErrorCode } from "@agent-harness/core";
import type { IHost } from "@agent-harness/host";
import { computerProfilesApplier, deleteComputerProfile, getComputerProfile, listComputerProfiles, putComputerProfile } from "@agent-harness/host/methods/ComputerProfiles";
import { HostVersions } from "@agent-harness/host/methods/Versions";
import { Scope } from "@agent-harness/protocol/Scopes";
import { METHODS } from "@agent-harness/protocol/methods/index";
import { fresh } from "../db/support";
import { openTestStore } from "../event-bus/StoreSupport";

const store = await openTestStore();
afterAll(async () => await store.close());

// Computer access profiles (docs/COMPUTER.md): the four methods over a store, with a recording stand-in for the version history.

type Recorded = { readonly key: string; readonly content: Record<string, unknown> | null; readonly source: string };

function world(options: { readonly history?: "off" | "on" | "failing" } = {}) {
  const { uow } = fresh();
  const recorded: Recorded[] = [];
  const history = options.history ?? "on";
  const recorder = Object.create(HostVersions.prototype) as HostVersions;
  Object.defineProperty(recorder, "enabled", { value: history !== "off" });
  recorder.latestOf = () => null;
  recorder.recordFull = async (_kind, key, content, opts) => {
    if (history === "failing") throw new Error("store down");
    recorded.push({ key, content, source: opts.source });
    return { version: recorded.length, changed: true };
  };
  const host = {
    kernel: { root: { get: (name: string) => (name === "versions" ? recorder : undefined) } },
    withEnv: async <T>(work: (env: unknown) => PromiseLike<T>): Promise<T> => await work({ uow }),
  } as unknown as IHost;
  return { host, uow, recorded };
}

const code = (promise: Promise<unknown>) => promise.then(() => "none", (error: { code?: string }) => error.code);
const caller = { id: "ann" } as never;
const news = { caller, name: "News sites", mode: "deny_list", patterns: ["Process:Notes.EXE", " title:*Bank* "] };

describe("the methods", () => {
  test("put creates a profile with cleaned patterns, list and get (by id and by name) read it", async () => {
    const { host } = world();
    const { profile } = await putComputerProfile(host, news);
    expect(profile).toMatchObject({ id: "news-sites", name: "News sites", mode: "deny_list", patterns: ["process:notes.exe", "title:*bank*"] });
    expect(profile.revision).toMatch(/^[0-9a-f]{12}$/);
    expect((await listComputerProfiles(host)).items.map((one) => one.id)).toEqual(["news-sites"]);
    expect((await getComputerProfile(host, "news-sites")).profile).toEqual(profile);
    expect((await getComputerProfile(host, "News sites")).profile).toEqual(profile);
  });

  test("a put with profile_id renames and keeps the id and the creation time", async () => {
    const { host } = world();
    const first = (await putComputerProfile(host, news)).profile;
    const renamed = (await putComputerProfile(host, { ...news, profileId: first.id, name: "Newspapers", mode: "allow_list" })).profile;
    expect(renamed).toMatchObject({ id: first.id, name: "Newspapers", mode: "allow_list", createdAt: first.createdAt });
    expect(renamed.revision).not.toBe(first.revision);
    expect((await listComputerProfiles(host)).items).toHaveLength(1);
  });

  test("a name another profile holds is refused", async () => {
    const { host } = world();
    await putComputerProfile(host, news);
    expect(await code(putComputerProfile(host, { ...news, profileId: "other" }))).toBe(ComputerProfileErrorCode.NameTaken);
  });

  test.each([
    ["no prefix", ["notes.exe"]],
    ["a path in a process", ["process:c:/apps/notes.exe"]],
    ["a bare star title", ["title:*"]],
    ["an empty entry", [" "]],
    ["an unknown prefix", ["class:Notepad"]],
    ["too long an entry", [`title:${"a".repeat(250)}`]],
    ["too many entries", Array.from({ length: 201 }, (_, index) => `process:p${index}.exe`)],
  ])("%s is an invalid pattern", async (_what, patterns) => {
    const { host, uow } = world();
    expect(await code(putComputerProfile(host, { ...news, patterns }))).toBe(ComputerProfileErrorCode.InvalidPattern);
    expect(await uow.computerProfiles.list()).toHaveLength(0);
  });

  test.each([
    ["an empty name", { name: "  " }],
    ["a name without a letter or digit", { name: "!!!" }],
    ["a name over 80 characters", { name: "n".repeat(81) }],
    ["a description over 300 characters", { description: "d".repeat(301) }],
    ["an unknown mode", { mode: "block_list" }],
  ])("%s is invalid input", async (_what, patch) => {
    const { host } = world();
    expect(await code(putComputerProfile(host, { ...news, ...patch }))).toBe("invalid_input");
  });

  test("get and delete of a profile that is not there say so", async () => {
    const { host, recorded } = world();
    expect(await code(getComputerProfile(host, "nope"))).toBe(ComputerProfileErrorCode.NotFound);
    expect(await code(deleteComputerProfile(host, "nope", caller))).toBe(ComputerProfileErrorCode.NotFound);
    expect(recorded).toEqual([]);
  });

  test("delete removes the profile", async () => {
    const { host } = world();
    await putComputerProfile(host, news);
    expect(await deleteComputerProfile(host, "news-sites", caller)).toEqual({ removed: true });
    expect((await listComputerProfiles(host)).items).toEqual([]);
  });

  test("the wire mode enum is the core enum", () => {
    const params = METHODS["computer_profiles.put"].params;
    for (const mode of Object.values(ComputerAccessProfileMode)) {
      expect(params.safeParse({ name: "x", mode, patterns: [] }).success).toBe(true);
    }
    expect(params.safeParse({ name: "x", mode: "other", patterns: [] }).success).toBe(false);
  });

  test.each([
    ["list", Scope.Any],
    ["get", Scope.Any],
    ["put", Scope.ConfigAdmin],
    ["delete", Scope.ConfigAdmin],
  ] as const)("computer_profiles.%s needs scope %s", (verb, scope) => {
    expect(METHODS[`computer_profiles.${verb}`].scope).toBe(scope);
  });
});

describe("the change event", () => {
  const events = async (): Promise<{ type: string; data: Record<string, unknown> }[]> => {
    const unit = await store.storage.unitOfWork();
    try {
      return (await (unit as unknown as { eventLog: { read(after: number, limit: number): Promise<{ type: string; data: Record<string, unknown> }[]> } }).eventLog.read(0, 1000)).filter((event) => event.type === EventType.ComputerProfilesChanged);
    } finally {
      await unit.commit();
    }
  };
  const committing = {
    kernel: { root: { get: () => undefined } },
    withEnv: async <T>(work: (env: unknown) => PromiseLike<T>): Promise<T> => {
      const uow = await store.storage.unitOfWork();
      const result = await work({ uow });
      await uow.commit();
      return result;
    },
  } as unknown as IHost;

  test("a put emits once with the profile id, an identical put emits none, a delete emits once", async () => {
    await putComputerProfile(committing, news);
    expect((await events()).map((event) => event.data)).toEqual([{ profile_id: "news-sites" }]);
    await putComputerProfile(committing, news);
    expect(await events()).toHaveLength(1);
    await deleteComputerProfile(committing, "news-sites", caller);
    expect(await events()).toHaveLength(2);
  });
});

describe("the version history", () => {
  const content = { name: "News sites", description: "", mode: "deny_list", patterns: ["process:notes.exe", "title:*bank*"] };

  test("a put records the snapshot with its caller's source", async () => {
    const { host, recorded } = world();
    await putComputerProfile(host, news);
    expect(recorded).toEqual([{ key: "news-sites", content, source: "api" }]);
  });

  test("a delete records the content and then a tombstone, before the row goes", async () => {
    const { host, recorded } = world();
    await putComputerProfile(host, news);
    recorded.length = 0;
    await deleteComputerProfile(host, "news-sites", caller);
    expect(recorded.map((one) => one.content)).toEqual([content, null]);
  });

  test("a history that fails refuses the delete and keeps the profile", async () => {
    const { host } = world({ history: "failing" });
    await putComputerProfile(host, news);
    expect(await code(deleteComputerProfile(host, "news-sites", caller))).toBe(AiErrorCode.VersionRecordFailed);
    expect((await listComputerProfiles(host)).items).toHaveLength(1);
  });

  test("a host with no history still writes and deletes", async () => {
    const { host, recorded } = world({ history: "off" });
    await putComputerProfile(host, news);
    await deleteComputerProfile(host, "news-sites", caller);
    expect(recorded).toEqual([]);
  });

  test("the applier restores content through the write path, refuses a bad one, and a tombstone deletes", async () => {
    const { host } = world();
    const applier = computerProfilesApplier(host);
    const context = { latestHash: null } as never;
    await applier.apply("news-sites", content, context);
    expect((await getComputerProfile(host, "news-sites")).profile).toMatchObject({ name: "News sites", patterns: content.patterns });
    expect(await code(applier.apply("news-sites", { ...content, patterns: ["notes.exe"] }, context))).toBe(ComputerProfileErrorCode.InvalidPattern);
    await applier.apply("news-sites", null, context);
    expect((await listComputerProfiles(host)).items).toEqual([]);
  });
});
