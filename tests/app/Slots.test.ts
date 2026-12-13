import { describe, expect, test } from "bun:test";

import { performClientAction, registerAction } from "@agent-harness/app/features/chat/ClientActions";
import type { ActionEnv } from "@agent-harness/app/features/chat/ClientActions";
import { applyViews } from "@agent-harness/app/slots/Sync";
import { APP_CONTRACT, UiSlot, createSlotRegistry, holds, ownerOf } from "@agent-harness/app/slots/Slots";
import type { Contribution, SlotFacts, When } from "@agent-harness/app/slots/Slots";

// The slot registry (docs/specs/UI_SLOTS.md): order, `when`, keys, the contract, ids, removal and replacement, and the namespaced actions.
// The React side (boundary per entry, hot change) is in SlotsUi.tsx.

const NAV = UiSlot.AppNavItem;
const entry = (id: string, order = 0, extra: Partial<Contribution<typeof NAV>> = {}): Contribution<typeof NAV> => ({ slot: NAV, id, order, render: () => null, ...extra });
const ids = (list: readonly { readonly id: string }[]): string[] => list.map((item) => item.id);
const quiet = () => {
  const warnings: string[] = [];
  return { warnings, registry: createSlotRegistry((message) => warnings.push(message)) };
};

describe("slot order", () => {
  test("by order, then by id", () => {
    const { registry } = quiet();
    registry.register(entry("b/two", 20));
    registry.register(entry("a/two", 20));
    registry.register(entry("app/one", 10));
    expect(ids(registry.list(NAV, {}))).toEqual(["app/one", "a/two", "b/two"]);
  });

  test("only the asked slot", () => {
    const { registry } = quiet();
    registry.register(entry("app/nav"));
    registry.register({ slot: UiSlot.SettingsTab, id: "app/tab", order: 0, render: () => null });
    expect(ids(registry.list(UiSlot.SettingsTab, {}))).toEqual(["app/tab"]);
  });
});

describe("when", () => {
  const facts: SlotFacts = { route: "chat", sessionType: "agent", tool: "shell" };
  test.each<[string, When | undefined, boolean]>([
    ["no condition holds", undefined, true],
    ["a matching leaf", { route: "chat" }, true],
    ["a leaf with a field that differs", { route: "memory" }, false],
    ["a leaf needs all its fields", { route: "chat", session_type: "chat" }, false],
    ["all of", { all: [{ route: "chat" }, { tool: "shell" }] }, true],
    ["all of, one false", { all: [{ route: "chat" }, { tool: "grep" }] }, false],
    ["any of", { any: [{ route: "memory" }, { session_type: "agent" }] }, true],
    ["any of, none true", { any: [{ route: "memory" }] }, false],
    ["not", { not: { route: "memory" } }, true],
  ])("%s", (_name, when, expected) => {
    expect(holds(when, facts)).toBe(expected);
  });

  test("the list drops an entry whose condition fails", () => {
    const { registry } = quiet();
    registry.register(entry("app/everywhere"));
    registry.register(entry("app/only-chat", 1, { when: { route: "chat" } }));
    expect(ids(registry.list(NAV, { route: "memory" }))).toEqual(["app/everywhere"]);
    expect(ids(registry.list(NAV, { route: "chat" }))).toEqual(["app/everywhere", "app/only-chat"]);
  });
});

describe("keys and the contract", () => {
  test("an entry with a key applies to that key and comes first; one without applies to all", () => {
    const { registry } = quiet();
    const tool = (id: string, key?: string): Contribution<typeof UiSlot.TurnPartTool> => ({ slot: UiSlot.TurnPartTool, id, order: 0, render: () => null, ...(key === undefined ? {} : { key }) });
    registry.register(tool("acme/shell", "shell"));
    registry.register(tool("acme/any"));
    expect(ids(registry.list(UiSlot.TurnPartTool, {}, "shell"))).toEqual(["acme/shell", "acme/any"]);
    expect(ids(registry.list(UiSlot.TurnPartTool, {}, "grep"))).toEqual(["acme/any"]);
  });

  test("an entry for a newer contract is skipped, the current one shown", () => {
    const { registry } = quiet();
    registry.register(entry("acme/now", 0, { contract: APP_CONTRACT }));
    registry.register(entry("acme/later", 1, { contract: APP_CONTRACT + 1 }));
    expect(ids(registry.list(NAV, {}))).toEqual(["acme/now"]);
  });
});

describe("ids", () => {
  test.each([
    ["a plain name", "pin"],
    ["no id after the owner", "acme/"],
    ["a capital", "Acme/pin"],
    ["two slashes", "acme/pin/more"],
  ])("%s is refused with a warning", (_name, id) => {
    const { registry, warnings } = quiet();
    registry.register(entry(id))();
    expect(registry.list(NAV, {})).toEqual([]);
    expect(warnings).toHaveLength(1);
  });

  test("an id already taken is refused and the first stays", () => {
    const { registry, warnings } = quiet();
    const first = entry("acme/pin", 1);
    registry.register(first);
    registry.register(entry("acme/pin", 2))();
    expect(ids(registry.list(NAV, {}))).toEqual(["acme/pin"]);
    expect(registry.list(NAV, {})[0]?.order).toBe(1);
    expect(warnings).toHaveLength(1);
  });

  test("the owner is the part before the slash", () => {
    expect(ownerOf("acme/pin")).toBe("acme");
    expect(ownerOf("pin")).toBeNull();
  });
});

describe("removal and replacement", () => {
  test("the remover takes the entry out and tells the listeners", () => {
    const { registry } = quiet();
    let calls = 0;
    registry.subscribe(() => (calls += 1));
    const remove = registry.register(entry("acme/pin"));
    expect(calls).toBe(1);
    remove();
    remove();
    expect(registry.list(NAV, {})).toEqual([]);
    expect(calls).toBe(2);
  });

  test("replacing an owner's set drops its old entries, keeps others', and notifies once", () => {
    const { registry, warnings } = quiet();
    let calls = 0;
    registry.register(entry("app/home"));
    registry.register(entry("acme/old"));
    registry.subscribe(() => (calls += 1));
    registry.replaceOwner("acme", [entry("acme/new"), entry("other/stray")]);
    expect(ids(registry.list(NAV, {}))).toEqual(["acme/new", "app/home"]);
    expect(warnings).toHaveLength(1);
    expect(calls).toBe(1);
  });

  test("the version moves with every change", () => {
    const { registry } = quiet();
    const before = registry.version();
    registry.register(entry("acme/pin"));
    expect(registry.version()).toBeGreaterThan(before);
  });
});

describe("namespaced client actions", () => {
  const env = {} as ActionEnv;

  test("a registered plugin action runs with its arguments", async () => {
    const seen: unknown[] = [];
    const remove = registerAction("acme/pin_turn", (_env, args) => void seen.push(args));
    await performClientAction("acme/pin_turn", { turn: "t1" }, env);
    expect(seen).toEqual([{ turn: "t1" }]);
    remove();
  });

  test.each([["no namespace", "pin"], ["a capital", "Acme/pin"]])("%s is refused", (_name, id) => {
    let ran = false;
    registerAction(id, () => void (ran = true))();
    expect(ran).toBe(false);
  });
});

describe("applying the served entries by owner", () => {
  const view = (owner: string, name: string) => ({ id: `${owner}/${name}`, owner, entry: { slot: "app.nav.item", order: 1, kind: "link", label: name, route: "/models" } });
  const run = (known: Map<string, number | null>, revs: [string, number][]) => {
    const { registry } = quiet();
    const replaced: string[] = [];
    const replaceOwner = registry.replaceOwner;
    const spy: typeof registry = {
      ...registry,
      replaceOwner: (owner: string, list: Parameters<typeof replaceOwner>[1]) => {
        replaced.push(owner);
        replaceOwner(owner, list);
      },
    };
    applyViews(spy,[view("one", "a"), view("two", "b")], known, new Map(revs));
    return replaced;
  };

  test.each([
    ["nothing known: both are put in", new Map<string, number | null>(), [["one", 1], ["two", 2]], ["one", "two"]],
    ["only the owner whose rev changed is replaced", new Map<string, number | null>([["one", 1], ["two", 2]]), [["one", 1], ["two", 3]], ["two"]],
    ["an owner served with no rev is always replaced", new Map<string, number | null>([["one", null], ["two", 2]]), [["two", 2]], ["one"]],
  ] as const)("%s", (_what, known, revs, expected) => {
    expect(run(new Map(known), [...revs] as [string, number][])).toEqual([...expected]);
  });
});

describe("where an entry comes from", () => {
  test("register stamps builtin, replaceOwner stamps plugin", () => {
    const { registry } = quiet();
    registry.register(entry("app/one"));
    registry.replaceOwner("acme", [entry("acme/two")]);
    expect(registry.list(NAV, {}).map((item) => [item.id, item.source])).toEqual([
      ["acme/two", "plugin"],
      ["app/one", "builtin"],
    ]);
  });

  test("a refusal for an unknown slot names the owner", () => {
    const { registry, warnings } = quiet();
    registry.register({ ...entry("acme/x"), slot: "nope.nothing" as typeof NAV });
    expect(warnings[0]).toContain('owner "acme"');
  });
});
