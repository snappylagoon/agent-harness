import { describe, expect, test } from "bun:test";

import { CommandAccess, CommandKind, CommandOrigin, CommandRequires } from "@agent-harness/kernel";
import type { ICommandEntry } from "@agent-harness/kernel";
import { CommandStanding, DEFAULT_COMMAND_POLICY, DisabledReason, ResolutionKind, buildCatalogue, resolveCommand, suggestNames } from "@agent-harness/plugin-commands";
import type { ICommandPolicy, ICommandSource } from "@agent-harness/plugin-commands";

// Resolution as a pure state machine: every state it can end in, from a catalogue, a policy and what the caller may do (docs/COMMANDS.md, "Resolution").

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
  make("review", { kind: CommandKind.Prompt, template: "Review $ARGUMENTS", handler: undefined, origin: CommandOrigin.User }),
  make("git:status", { kind: CommandKind.Prompt, template: "status", handler: undefined, origin: CommandOrigin.User }),
  make("triage", { kind: CommandKind.Prompt, template: "triage", handler: undefined, origin: CommandOrigin.Workspace }, null),
];
const catalogue = buildCatalogue(SOURCES);

const resolve = (name: string, args = "", over: { policy?: Partial<ICommandPolicy>; permits?: (requires: CommandRequires) => boolean; confirmed?: boolean } = {}) =>
  resolveCommand({ name, arguments: args, catalogue, policy: { ...DEFAULT_COMMAND_POLICY, ...over.policy }, permits: over.permits ?? (() => true), confirmed: over.confirmed ?? false });

describe("resolution ends in one of six states", () => {
  test.each([
    ["resolved: a prompt command expands its template", () => resolve("review", "src"), ResolutionKind.Resolved],
    ["resolved: an action", () => resolve("rename", "New title"), ResolutionKind.Resolved],
    ["resolved: a client command", () => resolve("queue"), ResolutionKind.Resolved],
    ["unknown: no such name", () => resolve("renmae"), ResolutionKind.Unknown],
    ["disabled: in commands.disabled", () => resolve("rename", "x", { policy: { disabled: ["rename"] } }), ResolutionKind.Disabled],
    ["disabled: not in commands.enabled", () => resolve("rename", "x", { policy: { enabled: ["git:*"] } }), ResolutionKind.Disabled],
    ["disabled: a working folder's command while commands.workspace is off", () => resolve("triage"), ResolutionKind.Disabled],
    ["forbidden: the caller may not admin the session", () => resolve("delete", "", { permits: (requires) => requires !== CommandRequires.Admin, confirmed: true }), ResolutionKind.Forbidden],
    ["invalid arguments: a required one is missing", () => resolve("rename"), ResolutionKind.InvalidArguments],
    ["needs confirmation: a command with confirm and no confirmed", () => resolve("delete"), ResolutionKind.NeedsConfirmation],
  ])("%s", (_what, run, kind) => {
    expect(run().kind).toBe(kind);
  });

  test("the plan carries what to do: the expanded text, the handler, the client action", () => {
    const prompt = resolve("review", "src/a.ts");
    const action = resolve("rename", "New title");
    const client = resolve("queue");
    expect(prompt.kind === ResolutionKind.Resolved && prompt.plan).toMatchObject({ kind: "prompt", text: "Review src/a.ts" });
    expect(action.kind === ResolutionKind.Resolved && action.plan).toMatchObject({ kind: "action", values: { title: "New title" } });
    expect(client.kind === ResolutionKind.Resolved && client.plan).toMatchObject({ kind: "client", clientAction: "open_queue" });
  });

  test("a confirmed command resolves", () => {
    expect(resolve("delete", "", { confirmed: true }).kind).toBe(ResolutionKind.Resolved);
  });

  test("a working folder's command resolves once commands.workspace is on", () => {
    expect(resolve("triage", "", { policy: { workspace: true } }).kind).toBe(ResolutionKind.Resolved);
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
    ["a prefix", "rev", ["review"]],
    ["the short name of a namespaced one", "status", ["git:status"]],
    ["nothing near", "zzzzzzzz", []],
  ])("%s", (_what, typed, expected) => {
    expect(suggestNames(typed, catalogue)).toEqual(expected);
    const resolved = resolve(typed);
    expect(resolved.kind === ResolutionKind.Unknown && resolved.suggestions).toEqual(expected);
  });
});

describe("two commands with one name", () => {
  const pair = (second: Partial<ICommandEntry>, secondOrigin: CommandOrigin = CommandOrigin.User) =>
    buildCatalogue([make("clash", {}), make("clash", { origin: secondOrigin, ...second }, null)]).map((row) => row.standing);

  test.each([
    ["a file without override is listed beside the built-in and does not answer", {}, CommandOrigin.User, [CommandStanding.Active, CommandStanding.Colliding]],
    ["a file with override answers, and the built-in is shadowed", { override: true }, CommandOrigin.User, [CommandStanding.Shadowed, CommandStanding.Active]],
    ["a working folder never overrides", { override: true }, CommandOrigin.Workspace, [CommandStanding.Active, CommandStanding.Colliding]],
  ])("%s", (_what, second, origin, expected) => {
    expect(pair(second, origin)).toEqual(expected);
  });

  test("a colliding row is off, and the reason says why", () => {
    const rows = buildCatalogue([make("clash", {}), make("clash", { origin: CommandOrigin.User }, null)]);
    const resolved = resolveCommand({ name: "clash", arguments: "", catalogue: rows.slice(1), policy: DEFAULT_COMMAND_POLICY, permits: () => true, confirmed: false });
    expect(resolved).toMatchObject({ kind: ResolutionKind.Disabled, why: DisabledReason.Colliding });
  });
});
