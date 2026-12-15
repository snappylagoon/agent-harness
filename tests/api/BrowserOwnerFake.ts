/** Per-OS fake native owner: builds the owner JSON for a platform's transport and a fake `--owner-request` helper process that speaks the owner protocol. */
import type { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { EventEmitter } from "node:events";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BrowserOwnerPlatform, BrowserOwnerTransport } from "@agent-harness/protocol/BrowserDriverCodes";

/** The `process.platform` value of each owner platform. */
export const NODE_PLATFORM: Record<BrowserOwnerPlatform, string> = { [BrowserOwnerPlatform.Windows]: "win32", [BrowserOwnerPlatform.Macos]: "darwin", [BrowserOwnerPlatform.Linux]: "linux" };
export const OWNER_PLATFORMS = Object.values(BrowserOwnerPlatform);
export const OWNER_PID = 4242;
export const OWNER_CREATED_AT = "133000000000000000";
const DRAIN_ID = `drain-${"a".repeat(64)}`;

export type HelperMode = "active" | "refuse" | "silent" | "oversized";
export type HelperCall = { program: string; args: string[]; frame: string; env: unknown };

export type FakeOwner = {
  platform: BrowserOwnerPlatform;
  nodePlatform: string;
  program: string;
  endpoint: string;
  /** The encoded owner JSON; `override` replaces or (with `undefined`) removes keys. */
  encoded(override?: Record<string, unknown>): string;
  spawnHelper: typeof spawn;
  calls: HelperCall[];
  mode: HelperMode;
  /** The epoch the owner considers live; a frame for another epoch gets an inactive answer. */
  liveEpoch: number;
  /** When true the owner answers a drain request with `DRAIN <id>` instead of `CLEAN`. */
  slowDrain: boolean;
  dispose(): Promise<void>;
};

const hex = (text: string) => Buffer.from(text).toString("hex");

export async function createFakeOwner(platform: BrowserOwnerPlatform): Promise<FakeOwner> {
  const dir = await mkdtemp(join(tmpdir(), "ah-owner-"));
  const program = join(dir, "owner.bin");
  const image = Buffer.from(`fake owner image ${platform}`);
  await writeFile(program, image);
  const digest = createHash("sha256").update(image).digest("hex");
  const unix = platform !== BrowserOwnerPlatform.Windows;
  const endpoint = unix ? `/tmp/ah-${platform}-browser.sock` : `ah-${platform}-browser`;
  const fake: FakeOwner = {
    platform, nodePlatform: NODE_PLATFORM[platform], program, endpoint, calls: [], mode: "active", liveEpoch: 1, slowDrain: false,
    encoded(override = {}) {
      const base: Record<string, unknown> = unix
        ? { transport: BrowserOwnerTransport.UnixSocket, program, program_digest: digest, socket_path: endpoint, owner: { pid: OWNER_PID, created_at: OWNER_CREATED_AT } }
        : { transport: BrowserOwnerTransport.NamedPipe, program, program_digest: digest, pipe_name: endpoint, owner: { pid: OWNER_PID, created_at: OWNER_CREATED_AT } };
      return JSON.stringify({ ...base, ...override });
    },
    spawnHelper: ((program: string, args: string[], options: { env?: unknown }) => {
      const child = Object.assign(new EventEmitter(), { stdout: new EventEmitter(), stdin: Object.assign(new EventEmitter(), { end(frame: string) { fake.calls.push({ program, args: [...args], frame, env: options.env }); queueMicrotask(() => answer(frame)); } }), kill() {} });
      const answer = (frame: string) => {
        if (fake.mode === "silent") return;
        if (fake.mode === "refuse") { child.emit("close", 1); return; }
        if (fake.mode === "oversized") { child.stdout.emit("data", Buffer.from("x".repeat(5000))); child.emit("close", 0); return; }
        const [verb, idHex, epoch] = frame.split(" ");
        let reply = "";
        if (verb === "ASSERT" || verb === "ASSERT_CLEANUP") reply = Number(epoch) === fake.liveEpoch ? `ACTIVE ${idHex} ${epoch}` : "INACTIVE";
        else if (frame.endsWith("CURRENT")) reply = `LEASE ${OWNER_PID} ${OWNER_CREATED_AT} 1 2`;
        else if (frame.endsWith("BROWSER_DRAIN")) reply = fake.slowDrain ? `DRAIN ${DRAIN_ID}` : "CLEAN";
        else if (verb === "WAIT") reply = `CLOSED ${idHex}`;
        child.stdout.emit("data", Buffer.from(`${reply}\n`));
        child.emit("close", 0);
      };
      return child;
    }) as unknown as typeof spawn,
    async dispose() { await rm(dir, { recursive: true, force: true }); },
  };
  return fake;
}

export const frameOf = (id: string, epoch: number, capability: string, verb = "ASSERT") => `${verb} ${hex(id)} ${epoch} ${capability}`;
export { DRAIN_ID };
