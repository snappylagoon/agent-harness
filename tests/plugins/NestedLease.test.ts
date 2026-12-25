import { describe, expect, test } from "bun:test";

import { AGENT_SESSION, ISSUE_READ } from "@agent-harness/core";
import type { IAiToolRuntime } from "@agent-harness/agent/tools/Contract";
import { AiToolInvocationSchema, aiToolListEverything } from "@agent-harness/agent/tools/Contract";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import { TIMER_TOOL, WORKTREE_READ, delegateTalkTools, fileTools, issueTools, timerTools, worktreeTools } from "@agent-harness/sessions";
import { MemoryAccessSpecSchema } from "@agent-harness/sessions/MemoryQuery";
import { searchTools } from "@agent-harness/sessions/SearchTools";
import type { LookupUnit } from "@agent-harness/sessions/MemoryLookup";
import { ConnectionTransactions, NestedLeaseError } from "@agent-harness/storage/orm/mikro/Unit";
import { fresh, seedSession } from "../db/support";

const ann = AiCallerSchema.parse({ id: "ann" });
const LEASE_TIMEOUT_MS = 300;

/**
 * Each plugin builds its tools from an `open` seam that asks the storage for a unit with its own label.
 * Driving the plugin through the full host needs a kernel; instead each row runs the public tool runtime
 * with a minimal fake storage whose `unitOfWork(label)` takes the strict lease and whose release frees it.
 */
async function world() {
  const made = fresh();
  const chat = (await seedSession(made.uow, { ownerId: ann.id, tenant: "default" })).session;
  await made.uow.commit();
  const lease = new ConnectionTransactions({ timeoutMs: LEASE_TIMEOUT_MS, strict: true });
  const opened: (string | undefined)[] = [];
  const openAs = (label: string) => async (): Promise<LookupUnit> => {
    opened.push(label);
    const release = await lease.acquire(undefined, label);
    let done = false;
    return { uow: made.uow, release: async () => void (done || ((done = true), release())) };
  };
  return { made, chat, lease, opened, openAs };
}
type World = Awaited<ReturnType<typeof world>>;

type Row = readonly [label: string, tool: string, input: Record<string, unknown>, runtimes: (w: World) => IAiToolRuntime[]];

const ROWS: readonly Row[] = [
  ["files.open", "attachment_list", {}, (w) => fileTools({ open: w.openAs("files.open"), files: () => ({}) as never }) as unknown as IAiToolRuntime[]],
  ["memory.open", "session", { op: "read", session_id: "none", scopes: ["turn_edges"] }, (w) => searchTools({ open: w.openAs("memory.open"), tenant: "default", access: MemoryAccessSpecSchema.parse({ search: true }) })],
  ["timers.open", TIMER_TOOL, { op: "list" }, (w) => timerTools({ open: w.openAs("timers.open") })],
  ["worktrees.open", WORKTREE_READ, { op: "list" }, (w) => worktreeTools({ open: w.openAs("worktrees.open"), tenant: "default", projectsBase: "unused" })],
  ["issues.open", ISSUE_READ, {}, (w) => issueTools({ open: w.openAs("issues.open"), tenant: "default" })],
  ["task_board.open", ISSUE_READ, {}, (w) => issueTools({ open: w.openAs("task_board.open"), tenant: "default" })],
  ["delegate_talk", AGENT_SESSION, { target: "x" }, (w) => delegateTalkTools({ open: async (label) => await w.openAs(label ?? "delegate_talk")(), pollMilliseconds: 5 })],
];

const runtimeFor = async (runtimes: IAiToolRuntime[], tool: string): Promise<IAiToolRuntime> => {
  for (const runtime of runtimes) {
    if ((await runtime.tools(aiToolListEverything())).some((spec) => spec.tool.name === tool)) return runtime;
  }
  throw new Error(`no tool ${tool}`);
};

describe("a plugin tool call never nests the connection lease", () => {
  test.each(ROWS)("%s", async (label, tool, input, build) => {
    const w = await world();
    const runtime = await runtimeFor(build(w), tool);
    const outcome = await runtime.invoke(
      AiToolInvocationSchema.parse({ callId: "c1", tool, input, enabled: aiToolListEverything(), caller: ann, conversationId: w.chat.id.replaceAll("-", "") }),
    );
    expect(JSON.stringify(outcome)).not.toContain("NestedLeaseError");
    expect(JSON.stringify(outcome)).not.toContain("nested_lease");
    expect(JSON.stringify(outcome)).not.toContain("lease_timeout");
    expect(w.opened.map((one) => one ?? label).at(0)?.startsWith(label)).toBe(true);
    const started = performance.now();
    (await w.lease.acquire(undefined, "after"))();
    expect(performance.now() - started).toBeLessThan(LEASE_TIMEOUT_MS / 2);
  });

  test("control: a second acquire in the flow of a held lease is rejected and names both labels", async () => {
    const lease = new ConnectionTransactions({ timeoutMs: LEASE_TIMEOUT_MS, strict: true });
    const release = await lease.acquire(undefined, "outer.unit");
    const error = await lease.acquire(undefined, "inner.unit", { label: "outer.unit", held: true, released: false }).catch((one: unknown) => one);
    release();
    expect(error).toBeInstanceOf(NestedLeaseError);
    expect((error as Error).message).toContain("outer.unit");
    expect((error as Error).message).toContain("inner.unit");
  });
});
