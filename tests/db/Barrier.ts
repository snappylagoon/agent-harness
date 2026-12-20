import { existsSync, mkdirSync, readdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";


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

export function newBarrier(dir: string): string {
  const barrier = join(dir, "barrier");
  mkdirSync(barrier, { recursive: true });
  return barrier;
}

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
      if (exitedEarly) {
        break;
      }
      throw new Error(`barrier: ${count} workers were not ready within ${timeoutMs} ms`);
    }
    await Bun.sleep(5);
  }
  writeFileSync(join(barrier, "go"), "");
}
