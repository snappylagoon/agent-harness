import { LayoutScopeKind, PaneKind } from "./Constants";
import { groupsOf, normalize } from "./Layout";
import type { DockTree, LayoutDoc, PaneRef } from "./Layout";
import { projectTasksPaneId } from "./ProjectTasksIdentity";

const TASKS_REF: PaneRef = { kind: PaneKind.Tasks, title: "Tasks" };

/**
 * Project Tasks layout policy.
 * - Global scope -> strips all Tasks panes.
 * - Project scope with `available === true` -> ensures one canonical `tasks:project:<id>` at its saved position.
 * - Project scope with `available === false` -> preserves any saved canonical Tasks placement without creating a new one.
 */
export function reconcileProjectTasks(doc: LayoutDoc, available = true): LayoutDoc {
  const projectId = doc.scope.kind === LayoutScopeKind.Project ? doc.scope.id : null;
  const canonical = projectId === null ? null : projectTasksPaneId(projectId);
  const taskIds = new Set(Object.keys(doc.panes).filter((id) => doc.panes[id]?.kind === PaneKind.Tasks));
  const groups = groupsOf(doc.dock);
  if (projectId !== null && !available) {
    return doc;
  }
  // Retain a moved canonical pane's position; otherwise replace the first legacy Tasks.
  const anchor = canonical !== null && groups.some((group) => group.tabs.includes(canonical))
    ? canonical
    : groups.flatMap((group) => group.tabs).find((id) => taskIds.has(id));
  const panes = Object.fromEntries(Object.entries(doc.panes).filter(([id]) => !taskIds.has(id)));
  if (canonical !== null) {
    const ref = doc.panes[canonical];
    panes[canonical] = ref?.kind === PaneKind.Tasks && ref.sessionId === undefined && /^Tasks(?: \(\d+\))?$/.test(ref.title ?? "") ? { ...TASKS_REF, title: ref.title } : TASKS_REF;
  }
  const mapTree = (tree: DockTree): DockTree => {
    if (tree.type === "split") {
      return { ...tree, children: tree.children.map(mapTree) };
    }
    const tabs = tree.tabs.flatMap((id) => id === anchor && canonical !== null ? [canonical] : taskIds.has(id) ? [] : [id]);
    if (canonical !== null && anchor === undefined && tree === groups[0]) {
      tabs.unshift(canonical);
    }
    const active = tree.active !== null && taskIds.has(tree.active) ? (tabs.includes(canonical ?? "") ? canonical : null) : tree.active;
    return { ...tree, tabs, active };
  };
  const next = normalize({
    ...doc,
    panes,
    dock: mapTree(doc.dock),
    active: doc.active !== null && taskIds.has(doc.active) ? canonical : doc.active,
  });
  // Keep subscribers and the dock quiet when the policy has nothing to repair.
  const samePanes = Object.keys(next.panes).length === Object.keys(doc.panes).length &&
    Object.entries(next.panes).every(([id, ref]) => JSON.stringify(ref) === JSON.stringify(doc.panes[id]));
  return samePanes && next.active === doc.active && JSON.stringify(next.dock) === JSON.stringify(doc.dock) ? doc : next;
}

/**
 * Projects `doc` for rendering in Dockview / FallbackWorkspace:
 * when Task Board is unavailable (`available === false`), hides `PaneKind.Tasks` panes from the rendered
 * dock while leaving the persisted `LayoutDoc` (and its saved Tasks placement) intact in `LayoutStore`.
 */
export function projectVisibleTasks(doc: LayoutDoc, available: boolean): LayoutDoc {
  if (available) {
    return doc;
  }
  const taskIds = new Set(Object.keys(doc.panes).filter((id) => doc.panes[id]?.kind === PaneKind.Tasks));
  if (taskIds.size === 0) {
    return doc;
  }
  const panes = Object.fromEntries(Object.entries(doc.panes).filter(([id]) => !taskIds.has(id)));
  const stripTree = (tree: DockTree): DockTree => {
    if (tree.type === "split") {
      return { ...tree, children: tree.children.map(stripTree) };
    }
    const tabs = tree.tabs.filter((id) => !taskIds.has(id));
    const active = tree.active !== null && taskIds.has(tree.active) ? (tabs[0] ?? null) : tree.active;
    return { ...tree, tabs, active };
  };
  return normalize({
    ...doc,
    panes,
    dock: stripTree(doc.dock),
    active: doc.active !== null && taskIds.has(doc.active) ? null : doc.active,
  });
}
