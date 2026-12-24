import { describe, expect, test } from "bun:test";

import type { AiCaller } from "@agent-harness/core";
import { EventType } from "@agent-harness/event-bus";
import type { Bus, BusEvent, NewEvent } from "@agent-harness/event-bus";
import { GitPriority } from "@agent-harness/plugin-projects";
import type { IGitOptions } from "@agent-harness/plugin-projects";
import type { WorkspaceState } from "@agent-harness/sessions/services";
import { TaskFolderStatusService } from "../../packages/host/src/methods/ProjectWorkspaceStatus";
import { TaskFolderStatusWatcher } from "../../packages/host/src/taskfolders/TaskFolderStatusWatcher";


const caller = { id: "u1" } as unknown as AiCaller;
const settle = async (): Promise<void> => {
  for (let at = 0; at < 30; at++) await Promise.resolve();
};

class FakeBus {
  readonly published: NewEvent[] = [];
  private readonly waiting: ((event: BusEvent) => void)[] = [];
  asBus(): Bus {
    const self = this;
    return {
      publish: async (event: NewEvent) => void self.published.push(event),
      subscribe: (_filter: unknown, options?: { signal?: AbortSignal }) => ({
        async *[Symbol.asyncIterator]() {
          for (;;) {
            const event = await new Promise<BusEvent | null>((resolve) => {
              self.waiting.push(resolve as (event: BusEvent) => void);
              options?.signal?.addEventListener("abort", () => resolve(null));
            });
            if (event === null) return;
            yield event;
          }
        },
      }),
    } as unknown as Bus;
  }
  emit(type: string, subject: string): void {
    this.waiting.shift()?.({ seq: 1, id: "e", type, source: "host", subject, data: {} } as unknown as BusEvent);
  }
  changed(): NewEvent[] {
    return this.published.filter((event) => event.type === EventType.TaskFolderChanged);
  }
}

function setup(sessions: readonly string[] = ["ses_1"]) {
  const bus = new FakeBus();
  let dirty = "";
  const calls: string[] = [];
  const priorities: Record<string, unknown> = {};
  const git = (args: readonly string[], _cwd?: string, options?: IGitOptions & { priority?: GitPriority }): string => {
    priorities[args[0] === "rev-parse" && args.includes("--absolute-git-dir") ? "git_dir" : args.includes("status") ? "status" : "other"] = options?.priority;
    calls.push(args[0] === "rev-parse" && args.includes("--absolute-git-dir") ? "git_dir" : args.includes("status") ? "status" : "other");
    if (args[0] === "rev-parse") return "h1";
    if (args[0] === "symbolic-ref") return "task/x";
    if (args.includes("status")) return dirty;
    throw new Error("no base");
  };
  const state: WorkspaceState = {
    name: "task",
    path: "/p/workspaces/task",
    repos: [{ name: "api", kind: "git", path: "/p/workspaces/task/api", present: true, worktree: true, branch: "task/x", worktrees: {}, dirty: false, unmerged: false }],
    dirty: false,
    unmerged: false,
    sessions,
    phase: "ready",
  };
  const watcher = new TaskFolderStatusWatcher({ git, watch: () => () => undefined });
  const service = new TaskFolderStatusService({ tenant: "t", bus: async () => bus.asBus(), listWorkspaces: async () => [state] }, { watcher, git });
  return { bus, service, calls, priorities, setDirty: (value: string) => void (dirty = value) };
}

describe("TaskFolderStatusService", () => {
  test("two status calls at once share one git read, and the git dirs are asked once", async () => {
    const t = setup();
    await Promise.all([t.service.status({ caller, projectId: "p" }), t.service.status({ caller, projectId: "p" })]);
    expect(t.calls.filter((call) => call === "git_dir")).toHaveLength(1);
    expect(t.calls.filter((call) => call === "status")).toHaveLength(1);
    t.service.dispose();
  });

  test.each([
    ["git_dir", GitPriority.Interactive],
    ["status", GitPriority.Background],
  ])("the %s read is tagged %s", async (call, priority) => {
    const t = setup();
    await t.service.status({ caller, projectId: "p" });
    expect(t.priorities[call]).toBe(priority);
    t.service.dispose();
  });

  test("the first status reads git and announces nothing", async () => {
    const t = setup();
    const [folder] = await t.service.status({ caller, projectId: "p" });
    expect(folder).toMatchObject({ name: "task", phase: "ready", freshness: "live", repos: [{ name: "api", branch: "task/x", dirtyCount: 0 }] });
    expect(t.bus.changed()).toHaveLength(0);
    t.service.dispose();
  });

  test("a later status without refresh answers the snapshot as cached", async () => {
    const t = setup();
    await t.service.status({ caller, projectId: "p" });
    t.setDirty(" M a\0");
    const [folder] = await t.service.status({ caller, projectId: "p" });
    expect(folder).toMatchObject({ freshness: "cached", repos: [{ dirtyCount: 0 }] });
    t.service.dispose();
  });

  test("refresh publishes task_folder.changed once when git changed, and nothing when it did not", async () => {
    const t = setup();
    await t.service.status({ caller, projectId: "p" });
    await t.service.status({ caller, projectId: "p", refresh: true });
    expect(t.bus.changed()).toHaveLength(0);
    t.setDirty(" M a\0");
    const [folder] = await t.service.status({ caller, projectId: "p", refresh: true });
    expect(folder?.repos[0]?.dirtyCount).toBe(1);
    expect(t.bus.changed()).toHaveLength(1);
    expect(t.bus.changed()[0]?.data).toMatchObject({ project_id: "p", name: "task", repos: ["api"], branches: { api: "task/x" }, phase: "ready" });
    await t.service.status({ caller, projectId: "p", refresh: true });
    expect(t.bus.changed()).toHaveLength(1);
    t.service.dispose();
  });

  test("the end of a turn of a bound session refreshes the folder once; another session does not", async () => {
    const t = setup();
    await t.service.status({ caller, projectId: "p" });
    await settle();
    t.setDirty(" M a\0");
    t.bus.emit(EventType.TurnEnded, "ses_other");
    await settle();
    expect(t.bus.changed()).toHaveLength(0);
    t.bus.emit(EventType.TurnEnded, "ses_1");
    await settle();
    expect(t.bus.changed()).toHaveLength(1);
    t.service.dispose();
  });

  test("a name that is not a task folder is refused", async () => {
    const t = setup();
    await expect(t.service.status({ caller, projectId: "p", name: "missing" })).rejects.toMatchObject({ code: "worktree_not_found" });
    await expect(t.service.status({ caller, projectId: "p", name: "a/b" })).rejects.toMatchObject({ code: "workspace_name_invalid" });
    t.service.dispose();
  });
});
