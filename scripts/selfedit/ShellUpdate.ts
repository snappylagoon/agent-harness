import { ANSWER } from "./Approval";
import type { ApprovalChannel } from "./Approval";
import type { ClockPort, NotifyPort } from "./Swap";

export type UpdaterPlatformEntry = { signature: string; url: string };
export type UpdaterManifest = { version: string; notes: string; pub_date: string; platforms: Record<string, UpdaterPlatformEntry> };

export const ShellUpdateOutcome = { UpToDate: "up_to_date", Installed: "installed", Rejected: "rejected", Failed: "failed" } as const;
export type ShellUpdateOutcome = (typeof ShellUpdateOutcome)[keyof typeof ShellUpdateOutcome];

const SEMVER = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+[0-9A-Za-z.-]+)?$/;

function checkUrl(value: unknown, field: string): void {
  if (typeof value !== "string" || value === "") throw new Error(`${field}: a url is required`);
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    throw new Error(`${field}: not a valid url`);
  }
  const local = url.hostname === "127.0.0.1" || url.hostname === "localhost";
  if (url.protocol !== "https:" && !(url.protocol === "http:" && local)) throw new Error(`${field}: must be https (http only for 127.0.0.1 or localhost)`);
}

function checkEntry(entry: unknown, field: string): void {
  if (typeof entry !== "object" || entry === null || Array.isArray(entry)) throw new Error(`${field}: must be an object`);
  const record = entry as Record<string, unknown>;
  for (const key of Object.keys(record)) if (key !== "signature" && key !== "url") throw new Error(`${field}.${key}: unknown key`);
  if (typeof record.signature !== "string" || record.signature.trim() === "") throw new Error(`${field}.signature: must not be empty`);
  checkUrl(record.url, `${field}.url`);
}

export function buildUpdaterManifest(input: {
  version: string;
  notes: string;
  pubDate: Date | string;
  platforms: Record<string, { signature: string; url: string }>;
}): UpdaterManifest {
  if (!SEMVER.test(input.version)) throw new Error(`version: not a semver version: ${input.version}`);
  const names = Object.keys(input.platforms);
  if (names.length === 0) throw new Error("platforms: at least one platform is required");
  const platforms: Record<string, UpdaterPlatformEntry> = {};
  for (const name of names) {
    const entry = input.platforms[name];
    checkEntry(entry, `platforms.${name}`);
    platforms[name] = { signature: entry?.signature ?? "", url: entry?.url ?? "" };
  }
  const pub = input.pubDate instanceof Date ? input.pubDate : new Date(input.pubDate);
  if (Number.isNaN(pub.getTime())) throw new Error("pub_date: not a valid date");
  return { version: input.version, notes: input.notes, pub_date: pub.toISOString(), platforms };
}

export function parseUpdaterManifest(text: string): UpdaterManifest {
  let raw: unknown;
  try {
    raw = JSON.parse(text);
  } catch {
    throw new Error("manifest: not valid JSON");
  }
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) throw new Error("manifest: must be an object");
  const record = raw as Record<string, unknown>;
  for (const key of Object.keys(record)) if (!["version", "notes", "pub_date", "platforms"].includes(key)) throw new Error(`${key}: unknown key`);
  if (typeof record.version !== "string" || !SEMVER.test(record.version)) throw new Error("version: not a semver version");
  if (typeof record.notes !== "string") throw new Error("notes: must be a string");
  if (typeof record.pub_date !== "string" || Number.isNaN(new Date(record.pub_date).getTime())) throw new Error("pub_date: not a valid date");
  const platforms = record.platforms;
  if (typeof platforms !== "object" || platforms === null || Array.isArray(platforms) || Object.keys(platforms).length === 0) throw new Error("platforms: at least one platform is required");
  const out: Record<string, UpdaterPlatformEntry> = {};
  for (const [name, entry] of Object.entries(platforms)) {
    checkEntry(entry, `platforms.${name}`);
    out[name] = { signature: (entry as UpdaterPlatformEntry).signature, url: (entry as UpdaterPlatformEntry).url };
  }
  return { version: record.version, notes: record.notes, pub_date: record.pub_date, platforms: out };
}

function parseVersion(value: string): { core: number[]; pre: string[] | null } {
  const match = SEMVER.exec(value);
  if (match === null) throw new Error(`version: not a semver version: ${value}`);
  return { core: [Number(match[1]), Number(match[2]), Number(match[3])], pre: match[4] === undefined ? null : match[4].split(".") };
}

export function isNewerVersion(current: string, candidate: string): boolean {
  const a = parseVersion(current);
  const b = parseVersion(candidate);
  for (let i = 0; i < 3; i += 1) {
    const x = a.core[i] ?? 0;
    const y = b.core[i] ?? 0;
    if (x !== y) return y > x;
  }
  if (a.pre === null) return false;
  if (b.pre === null) return true;
  for (let i = 0; i < Math.max(a.pre.length, b.pre.length); i += 1) {
    const x = a.pre[i];
    const y = b.pre[i];
    if (x === undefined) return true;
    if (y === undefined) return false;
    if (x === y) continue;
    const xn = /^\d+$/.test(x);
    const yn = /^\d+$/.test(y);
    if (xn && yn) return Number(y) > Number(x);
    if (xn !== yn) return xn;
    return y > x;
  }
  return false;
}

export type ShellUpdatePlan = { action: "none" | "update"; reason: string; entry?: UpdaterPlatformEntry; resetSidecarPointer: boolean };

export function planShellUpdate(opts: { current: string; manifest: UpdaterManifest; target: string; activeSidecarPointer: string | null }): ShellUpdatePlan {
  const { current, manifest, target, activeSidecarPointer } = opts;
  if (!isNewerVersion(current, manifest.version)) return { action: "none", reason: `${current} is up to date (latest ${manifest.version})`, resetSidecarPointer: false };
  const entry = manifest.platforms[target];
  if (entry === undefined) return { action: "none", reason: `no bundle for ${target} in ${manifest.version}`, resetSidecarPointer: false };
  const reset = activeSidecarPointer !== null;
  return { action: "update", reason: `${current} -> ${manifest.version}${reset ? "; the versioned sidecar pointer is reset" : ""}`, entry, resetSidecarPointer: reset };
}

export type ShellUpdateSummary = { from: string; to: string; notes: string; target: string; resetSidecarPointer: boolean };
export type ShellUpdateResult = { outcome: ShellUpdateOutcome; reason: string; from: string; to: string };

export type ShellUpdatePorts = {
  check: () => Promise<string | null>;
  approve: (summary: ShellUpdateSummary) => Promise<{ approved: boolean; by: string }>;
  backup: () => Promise<void>;
  install: () => Promise<void>;
  resetPointer: () => Promise<void>;
  restorePointer: () => Promise<void>;
  verifyAfterRestart?: () => Promise<boolean>;
  notify: NotifyPort;
  journal: (entry: { at: number; step: string; detail?: string }) => void;
  clock: ClockPort;
};

export type ShellUpdateOptions = { current: string; target: string; activeSidecarPointer: string | null };

export function channelApprove(channel: ApprovalChannel, newId: () => string, timeoutMs: number): ShellUpdatePorts["approve"] {
  return async (summary) => {
    const approvalId = newId();
    await channel.publish({
      approvalId,
      sha: `shell-${summary.to}`,
      gates: [],
      costUsd: 0,
      protectedTouched: [],
      diffStat: { files: 0, insertions: 0, deletions: 0 },
      reasons: [`desktop shell update ${summary.from} -> ${summary.to}`],
    });
    const answer = await channel.wait(approvalId, timeoutMs);
    if (answer === ANSWER.Approve) return { approved: true, by: "user" };
    return { approved: false, by: answer === ANSWER.Reject ? "user" : "timeout" };
  };
}

export async function runShellUpdate(opts: ShellUpdateOptions, ports: ShellUpdatePorts): Promise<ShellUpdateResult> {
  const log = (step: string, detail?: string): void => ports.journal({ at: ports.clock.now(), step, detail });
  const text = await ports.check();
  if (text === null) {
    log("check", "no manifest");
    return { outcome: ShellUpdateOutcome.UpToDate, reason: "no update manifest", from: opts.current, to: opts.current };
  }
  const manifest = parseUpdaterManifest(text);
  const plan = planShellUpdate({ current: opts.current, manifest, target: opts.target, activeSidecarPointer: opts.activeSidecarPointer });
  const from = opts.current;
  const to = manifest.version;
  log("plan", plan.reason);
  if (plan.action === "none") return { outcome: ShellUpdateOutcome.UpToDate, reason: plan.reason, from, to: from };

  const answer = await ports.approve({ from, to, notes: manifest.notes, target: opts.target, resetSidecarPointer: plan.resetSidecarPointer });
  log("approve", `${answer.approved ? "approved" : "rejected"} by ${answer.by}`);
  if (!answer.approved) return { outcome: ShellUpdateOutcome.Rejected, reason: `not approved (${answer.by}); nothing installed`, from, to };

  const fail = async (step: string, error: unknown): Promise<ShellUpdateResult> => {
    const reason = `${step} failed: ${error instanceof Error ? error.message : String(error)}`;
    log("failed", reason);
    await ports.notify.notify({ level: "error", title: "Desktop update failed", message: reason, outcome: ShellUpdateOutcome.Failed });
    return { outcome: ShellUpdateOutcome.Failed, reason, from, to };
  };

  try {
    await ports.backup();
  } catch (error) {
    return fail("backup", error);
  }
  log("backup");
  let reset = false;
  try {
    if (plan.resetSidecarPointer) {
      await ports.resetPointer();
      reset = true;
      log("reset_pointer");
    }
    await ports.install();
    log("install");
  } catch (error) {
    if (reset) await ports.restorePointer().catch(() => undefined);
    return fail("install", error);
  }
  if (ports.verifyAfterRestart !== undefined) {
    let healthy = false;
    try {
      healthy = await ports.verifyAfterRestart();
    } catch {
      healthy = false;
    }
    if (!healthy) return fail("verify", new Error("the updated shell did not report healthy"));
  }
  await ports.notify.notify({ level: "info", title: "Desktop updated", message: `Updated ${from} -> ${to}`, outcome: ShellUpdateOutcome.Installed });
  return { outcome: ShellUpdateOutcome.Installed, reason: `updated ${from} -> ${to}`, from, to };
}
