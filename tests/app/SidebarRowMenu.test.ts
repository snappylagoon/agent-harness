import { describe, expect, test } from "bun:test";

import { GLOBAL_WORKSPACE } from "@agent-harness/app/features/navigation/Routes";
import { NewSessionKind, newSessionPlan } from "@agent-harness/app/features/navigation/NewSession";
import { RowAction, RowKind, rowActions, rowKind } from "@agent-harness/app/features/sidebar/RowMenu";
import { menuPoint } from "@agent-harness/app/features/sidebar/RowContextMenu";


const FACTS = { dock: true, running: false, unseen: false };

describe("rowKind", () => {
  test.each([
    [{ subAgent: true, inProject: true }, RowKind.SubAgent],
    [{ subAgent: false, inProject: true }, RowKind.Orchestrator],
    [{ subAgent: false, inProject: false }, RowKind.Chat],
  ])("%j is %s", (row, kind) => {
    expect(rowKind(row)).toBe(kind);
  });
});

describe("rowActions", () => {
  test.each([
    [RowKind.Chat, FACTS, ["open", "open_split", "rename", "settings", "automation", "copy_id", "archive"]],
    [RowKind.Chat, { ...FACTS, dock: false }, ["open", "rename", "settings", "automation", "copy_id", "archive"]],
    [RowKind.Chat, { ...FACTS, pinned: false }, ["open", "open_split", "pin", "rename", "settings", "automation", "copy_id", "archive"]],
    [RowKind.Chat, { ...FACTS, pinned: true }, ["open", "open_split", "unpin", "rename", "settings", "automation", "copy_id", "archive"]],
    [RowKind.Orchestrator, FACTS, ["open", "open_split", "open_tasks", "rename", "settings", "automation", "copy_id", "archive"]],
    [RowKind.Orchestrator, { ...FACTS, pinned: false }, ["open", "open_split", "open_tasks", "pin", "rename", "settings", "automation", "copy_id", "archive"]],
    [RowKind.Orchestrator, { ...FACTS, pinned: true }, ["open", "open_split", "open_tasks", "unpin", "rename", "settings", "automation", "copy_id", "archive"]],
    [RowKind.SubAgent, FACTS, ["open", "open_split", "open_parent", "copy_id"]],
    [RowKind.SubAgent, { ...FACTS, pinned: false }, ["open", "open_split", "open_parent", "copy_id"]],
    [RowKind.SubAgent, { ...FACTS, pinned: true }, ["open", "open_split", "open_parent", "copy_id"]],
    [RowKind.SubAgent, { ...FACTS, running: true }, ["open", "open_split", "open_parent", "stop", "copy_id"]],
    [RowKind.SubAgent, { ...FACTS, unseen: true }, ["open", "open_split", "open_parent", "mark_seen", "copy_id"]],
  ] as const)("%s with %j offers %j", (kind, facts, expected) => {
    expect(rowActions(kind, facts)).toEqual([...expected]);
  });

  test("orchestrator-only and subagent-only actions are offered to no other kind", () => {
    const all = { dock: true, running: true, unseen: true };
    const kinds = Object.values(RowKind);
    for (const [action, only] of [[RowAction.OpenTasks, RowKind.Orchestrator], [RowAction.OpenParent, RowKind.SubAgent], [RowAction.Stop, RowKind.SubAgent], [RowAction.MarkSeen, RowKind.SubAgent]] as const) {
      expect(kinds.filter((kind) => rowActions(kind, all).includes(action))).toEqual([only]);
    }
  });
});

describe("newSessionPlan", () => {
  const project = { kind: "project", id: "p 1" } as const;
  test.each([
    [GLOBAL_WORKSPACE, "/chats", NewSessionKind.Chat, "/chats/new"],
    [GLOBAL_WORKSPACE, null, NewSessionKind.Chat, "/chats/new"],
    [GLOBAL_WORKSPACE, "/projects", NewSessionKind.PickProject, "/projects"],
    [GLOBAL_WORKSPACE, "/projects?x=1", NewSessionKind.PickProject, "/projects"],
    [project, "/projects/p%201", NewSessionKind.Orchestrator, "/projects/p%201/new"],
  ] as const)("%j at %s is %s going to %s", (scope, target, kind, path) => {
    expect(newSessionPlan(scope, target)).toEqual({ kind, path });
  });
});

describe("menuPoint", () => {
  const row = { left: 10, bottom: 100 };
  test.each([
    [{ clientX: 40, clientY: 60 }, { x: 40, y: 60 }],
    [{ clientX: 0, clientY: 0 }, { x: 26, y: 100 }],
  ])("%j opens at %j", (event, point) => {
    expect(menuPoint(event, row)).toEqual(point);
  });
});
