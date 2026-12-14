import { withTimeout } from "@agent-harness/core/Async";

export type ManagedBuildProcess = { readonly exited: Promise<number>; stopTree(): Promise<void> };
const BuildStageEvent = { Exited: "exited", Deadline: "deadline", Failed: "failed" } as const;
type BuildStageEvent = { kind: typeof BuildStageEvent.Exited; code: number }
  | { kind: typeof BuildStageEvent.Deadline } | { kind: typeof BuildStageEvent.Failed };

/** The first terminal event owns the result; a late zero exit cannot erase a deadline. */
export async function runManagedBuildStage(child: ManagedBuildProcess, step: string, timeoutMs: number, cleanupMs = 15000): Promise<void> {
  const deadlineAt = performance.now() + timeoutMs;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let event: BuildStageEvent;
  try {
    event = await Promise.race([
      child.exited.then(code => ({ kind: BuildStageEvent.Exited, code }), () => ({ kind: BuildStageEvent.Failed })) as Promise<BuildStageEvent>,
      new Promise<BuildStageEvent>(resolve => { timer = setTimeout(() => resolve({ kind: BuildStageEvent.Deadline }), timeoutMs); }),
    ]);
  } finally { clearTimeout(timer); }
  if (event.kind === BuildStageEvent.Exited && performance.now() < deadlineAt) {
    if (event.code !== 0) throw new Error(`managed_desktop_build_failed_${step}`);
    return;
  }
  console.error(`${event.kind === BuildStageEvent.Failed ? "FAILED" : "STALE"}: ${step}`);
  try {
    await withTimeout(cleanupMs / 1000, async () => { await Promise.all([child.stopTree(), child.exited]); });
  } catch { throw new Error(`managed_desktop_build_cleanup_unconfirmed_${step}`); }
  throw new Error(`managed_desktop_build_deadline_${step}`);
}
