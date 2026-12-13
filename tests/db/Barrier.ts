import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

// A start barrier for the two-process races. Each worker opens its store, says it is ready, and waits for "go"; the test
// says "go" only once every worker is ready. Without it a worker that starts late (a loaded machine) can finish its rounds
// before the other one has started, and the race that the scenario asserts on never happens.
// The rendezvous is a folder (env BARRIER_DIR): `ready-<who>` files in, one `go` file out.

/** Worker side: announce readiness and wait for `go`. A no-op when BARRIER_DIR is not set. */
export async function arriveAtBarrier(who: string, timeoutMs = 60_000): Promise<void> {
  const dir = process.env.BARRIER_DIR;
  if (dir === undefined || dir === "") {
    return;
  }
  writeFileSync(join(dir, `ready-${who}`), "");
  const until = Date.now() + timeoutMs;
  while (!existsSync(join(dir, "go"))) {
    if (Date.now() > until) {
      throw new Error(`barrier: no go within ${timeoutMs} ms`);
    }
    await Bun.sleep(2);
  }
}

/**
 * Worker side: a rendezvous at the end of each round's read, so that both workers hold a read when either writes. Only when
 * BARRIER_ROUNDS is set (the deferred scenarios, which assert that a stale read snapshot is found out): started together,
 * two workers can still run one after the other on a loaded machine (one gets the CPU for all its rounds before the other
 * wakes), and then nothing would ever be stale. Not used with immediate transactions: there the read already holds the write
 * lock, and a worker waiting for the other here would wait for ever.
 */
export async function syncRound(who: string, round: number, timeoutMs = 60_000): Promise<void> {
  const dir = process.env.BARRIER_DIR;
  const peers = Number(process.env.BARRIER_ROUNDS ?? "0");
  if (dir === undefined || dir === "" || peers < 2) {
    return;
  }
  writeFileSync(join(dir, `round-${round}-${who}`), "");
  const until = Date.now() + timeoutMs;
  while (readdirSync(dir).filter((name) => name.startsWith(`round-${round}-`)).length < peers) {
    if (Date.now() > until) {
      throw new Error(`barrier: the other worker never reached round ${round} within ${timeoutMs} ms`);
    }
    await Bun.sleep(1);
  }
}

/** Test side: a fresh barrier folder inside `dir`. */
export function newBarrier(dir: string): string {
  const barrier = join(dir, "barrier");
  mkdirSync(barrier, { recursive: true });
  return barrier;
}

/** Test side: wait until `count` workers are ready, then release them all at once. Fails clearly if one never arrives. */
export async function releaseWhenReady(barrier: string, count: number, children: readonly { readonly exited: Promise<number> }[], timeoutMs = 60_000): Promise<void> {
  const until = Date.now() + timeoutMs;
  let exitedEarly = false;
  for (const child of children) {
    void child.exited.then(() => {
      exitedEarly = true;
    });
  }
  while (readdirSync(barrier).filter((name) => name.startsWith("ready-")).length < count) {
    if (Date.now() > until || exitedEarly) {
      // an exit before `go` is a crash (its stderr is reported by the caller's exit-code check); do not wait for a worker that is gone
      if (exitedEarly) {
        break;
      }
      throw new Error(`barrier: ${count} workers were not ready within ${timeoutMs} ms`);
    }
    await Bun.sleep(5);
  }
  writeFileSync(join(barrier, "go"), "");
}
