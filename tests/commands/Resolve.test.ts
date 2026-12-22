import { describe, expect, test } from "bun:test";

import { CommandAccess, CommandKind, CommandOrigin, CommandRequires, UserPromptOrigin } from "@agent-harness/kernel";
import type { ICommandEntry, IUserPromptEntry } from "@agent-harness/kernel";
import { CommandStanding, DEFAULT_COMMAND_POLICY, DisabledReason, ResolutionKind, buildCatalogue, resolveCommand, suggestNames } from "@agent-harness/plugin-commands";
import type { ICommandPolicy, ICommandSource } from "@agent-harness/plugin-commands";
import {
  DEFAULT_USER_PROMPT_POLICY,
  UserPromptDisabledReason,
  UserPromptStanding,
  buildUserPromptCatalogue,
  userPromptDisabledReason,
} from "@agent-harness/plugin-prompts";


const done: ICommandEntry["handler"] = () => ({ ok: true, message: "done", effects: [] });
const make = (name: string, entry: Partial<ICommandEntry>, plugin: string | null = "p"): ICommandSource => ({
  id: name,
  plugin,
  entry: { kind: CommandKind.Action, description: name, access: CommandAccess.Write, handler: done, origin: CommandOrigin.Builtin, ...entry },
});

const SOURCES: readonly ICommandSource[] = [
  make("rename", { arguments: [{ name: "title", description: "", required: true, type: "string" }] }),
  make("delete", { confirm: true, access: CommandAccess.Admin }),
  make("queue", { kind: CommandKind.Client, clientAction: "open_queue", handler: undefined, access: CommandAccess.Read }),
  make("git:status", { origin: CommandOrigin.Plugin }),
];
const catalogue = buildCatalogue(SOURCES);

const resolve = (name: string, args = "", over: { policy?: Partial<ICommandPolicy>; permits?: (requires: CommandRequires) => boolean; confirmed?: boolean } = {}) =>
  resolveCommand({ name, arguments: args, catalogue, policy: { ...DEFAULT_COMMAND_POLICY, ...over.policy }, permits: over.permits ?? (() => true), confirmed: over.confirmed ?? false });

describe("command resolution ends in one of six states", () => {
  test.each([
    ["resolved: an action", () => resolve("rename", "New title"), ResolutionKind.Resolved],
    ["resolved: a client command", () => resolve("queue"), ResolutionKind.Resolved],
    ["unknown: no such name", () => resolve("renmae"), ResolutionKind.Unknown],
    ["disabled: in commands.disabled", () => resolve("rename", "x", { policy: { disabled: ["rename"] } }), ResolutionKind.Disabled],
    ["disabled: not in commands.enabled", () => resolve("rename", "x", { policy: { enabled: ["git:*"] } }), ResolutionKind.Disabled],
    ["forbidden: the caller may not admin the session", () => resolve("delete", "", { permits: (requires) => requires !== CommandRequires.Admin, confirmed: true }), ResolutionKind.Forbidden],
    ["invalid arguments: a required one is missing", () => resolve("rename"), ResolutionKind.InvalidArguments],
    ["needs confirmation: a command with confirm and no confirmed", () => resolve("delete"), ResolutionKind.NeedsConfirmation],
  ])("%s", (_what, run, kind) => {
    expect(run().kind).toBe(kind);
  });

  test("the plan carries what to do: the handler or the client action", () => {
    const action = resolve("rename", "New title");
    const client = resolve("queue");
    expect(action.kind === ResolutionKind.Resolved && action.plan).toMatchObject({ kind: "action", values: { title: "New title" } });
    expect(client.kind === ResolutionKind.Resolved && client.plan).toMatchObject({ kind: "client", clientAction: "open_queue" });
  });

  test("a confirmed command resolves", () => {
    expect(resolve("delete", "", { confirmed: true }).kind).toBe(ResolutionKind.Resolved);
  });

  test("a pattern enables a namespace", () => {
    expect(resolve("git:status", "", { policy: { enabled: ["git:*"] } }).kind).toBe(ResolutionKind.Resolved);
  });

  test("the checks run in order: off before forbidden before arguments before confirmation", () => {
    const off = resolve("delete", "", { policy: { disabled: ["delete"] }, permits: () => false });
    const forbidden = resolve("delete", "", { permits: () => false });
    expect([off.kind, forbidden.kind]).toEqual([ResolutionKind.Disabled, ResolutionKind.Forbidden]);
  });
});

describe("what is suggested for a name that is no command", () => {
  test.each([
    ["a typo", "renmae", ["rename"]],
    ["a prefix", "que", ["queue"]],
    ["the short name of a namespaced one", "status", ["git:status"]],
    ["nothing near", "zzzzzzzz", []],
  ])("%s", (_what, typed, expected) => {
    expect(suggestNames(typed, catalogue)).toEqual(expected);
    const resolved = resolve(typed);
    expect(resolved.kind === ResolutionKind.Unknown && resolved.suggestions).toEqual(expected);
  });
});

describe("two commands with one name", () => {
  test("a plugin command colliding with a built-in is marked colliding and disabled", () => {
    const rows = buildCatalogue([make("clash", {}), make("clash", { origin: CommandOrigin.Plugin }, "other")]);
    expect(rows.map((row) => row.standing)).toEqual([CommandStanding.Active, CommandStanding.Colliding]);
    const resolved = resolveCommand({ name: "clash", arguments: "", catalogue: rows.slice(1), policy: DEFAULT_COMMAND_POLICY, permits: () => true, confirmed: false });
    expect(resolved).toMatchObject({ kind: ResolutionKind.Disabled, why: DisabledReason.Colliding });
  });
});

describe("user prompt catalogue precedence and overrides", () => {
  const promptSource = (name: string, entry: Partial<IUserPromptEntry>, plugin: string | null = "p") => ({
    id: `${name}:${entry.origin ?? "shipped"}`,
    plugin,
    entry: { name, description: name, template: "Do $ARGUMENTS", origin: UserPromptOrigin.Shipped, ...entry },
  });

  test.each([
    ["a user file without override collides beside a shipped prompt", {}, UserPromptOrigin.User, [UserPromptStanding.Active, UserPromptStanding.Colliding]],
    ["a user file with override shadows a shipped prompt", { override: true }, UserPromptOrigin.User, [UserPromptStanding.Shadowed, UserPromptStanding.Active]],
    ["a workspace prompt never overrides", { override: true }, UserPromptOrigin.Workspace, [UserPromptStanding.Active, UserPromptStanding.Colliding]],
  ])("%s", (_what, second, origin, expected) => {
    const rows = buildUserPromptCatalogue([promptSource("review", {}), promptSource("review", { origin, ...second }, null)]);
    expect(rows.map((row) => row.standing)).toEqual(expected);
  });

  test("workspace prompts are workspace_off until policy.workspace is true", () => {
    const [row] = buildUserPromptCatalogue([promptSource("triage", { origin: UserPromptOrigin.Workspace }, null)]);
    expect(userPromptDisabledReason(row!, DEFAULT_USER_PROMPT_POLICY)).toBe(UserPromptDisabledReason.WorkspaceOff);
    expect(userPromptDisabledReason(row!, { ...DEFAULT_USER_PROMPT_POLICY, workspace: true })).toBeNull();
  });
});
