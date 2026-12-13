/**
 * `bun scripts/SelfEditProof.ts --report=<golden report dir> --log=<candidate log> [--base=<ref>] [--out=<dir>] [--webview2=<json>] [--journal=<json>]`
 * writes `proof.json` and `proof.md` for the candidate in the current worktree (S3.2, docs/SELF_EDIT.md). Git and the file system
 * are behind `ProofRunner`; the tests use a fake one. It never starts a process but `git`.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";

import { parseReportJson, REPORT_JSON, REPORT_MD } from "./golden/Report";
import { buildProof, writeProof } from "./selfedit/Proof";
import type { ProofBundle, Webview2Result } from "./selfedit/Proof";
import type { VerifyResult } from "../tests/golden/support/JournalVerifier";

export type ProofRunner = {
  git: (args: string[]) => string;
  read: (path: string) => string | null;
  write: (path: string, text: string) => void;
  mkdir: (dir: string) => void;
  now: () => Date;
  cwd: string;
};

export type ProofArgs = { report: string; log: string; base: string; out: string; webview2: string | undefined; journal: string | undefined };

export function parseProofArgs(argv: readonly string[]): { ok: true; args: ProofArgs } | { ok: false; error: string } {
  const args: ProofArgs = { report: "work/golden", log: "", base: "feature/self-edit-handover", out: "work/self-edit-proof", webview2: undefined, journal: undefined };
  for (const raw of argv) {
    const [name, value] = raw.split("=", 2);
    if (value === undefined || value === "") return { ok: false, error: `unknown or empty argument ${raw}` };
    if (name === "--report") args.report = value;
    else if (name === "--log") args.log = value;
    else if (name === "--base") args.base = value;
    else if (name === "--out") args.out = value;
    else if (name === "--webview2") args.webview2 = value;
    else if (name === "--journal") args.journal = value;
    else return { ok: false, error: `unknown argument ${raw}` };
  }
  return args.log === "" ? { ok: false, error: "--log=<candidate log file> is required" } : { ok: true, args };
}

function readJson<T>(runner: ProofRunner, path: string | undefined): T | undefined {
  const text = path === undefined ? null : runner.read(path);
  return text === null ? undefined : (JSON.parse(text) as T);
}

/** Build and write the bundle; returns it with the written paths. */
export function runProof(args: ProofArgs, runner: ProofRunner): { bundle: ProofBundle; files: string[] } {
  const reportText = runner.read(`${args.report}/${REPORT_JSON}`);
  const logText = runner.read(args.log);
  if (logText === null) throw new Error(`candidate log not found: ${args.log}`);
  const bundle = buildProof({
    sha: runner.git(["rev-parse", "HEAD"]).trim(),
    base: args.base,
    worktree: runner.cwd,
    createdAt: runner.now().toISOString(),
    report: reportText === null ? null : (parseReportJson(reportText) ?? null),
    reportMd: runner.read(`${args.report}/${REPORT_MD}`),
    logLines: logText.split(/\r?\n/),
    journal: readJson<VerifyResult>(runner, args.journal),
    webview2: readJson<Webview2Result>(runner, args.webview2) ?? null,
    diffStatText: runner.git(["diff", "--stat=400,400", `${args.base}...HEAD`]),
  });
  return { bundle, files: writeProof(args.out, bundle, runner) };
}

if (import.meta.main) {
  const parsed = parseProofArgs(process.argv.slice(2));
  if (!parsed.ok) {
    console.error(parsed.error);
    process.exit(2);
  }
  const runner: ProofRunner = {
    cwd: resolve("."),
    now: () => new Date(),
    git: (args) => {
      const out = Bun.spawnSync(["git", ...args], { stdout: "pipe", stderr: "pipe" });
      if (out.exitCode !== 0) throw new Error(`git ${args.join(" ")} failed: ${out.stderr.toString()}`);
      return out.stdout.toString();
    },
    read: (path) => (existsSync(path) ? readFileSync(path, "utf8") : null),
    write: (path, text) => writeFileSync(path, text),
    mkdir: (dir) => void mkdirSync(dir, { recursive: true }),
  };
  const { bundle, files } = runProof(parsed.args, runner);
  console.log(`proof written: ${files.join(", ")}`);
  console.log(bundle.candidateLog.errorCount === 0 ? "candidate log: clean" : `candidate log: ${bundle.candidateLog.errorCount} error(s)`);
}
