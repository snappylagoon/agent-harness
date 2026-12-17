// `bun scripts/ResizeProbeRun.ts --port <cdp-port> [--target left|right|dock] [--distance 200] [--steps 60] [--delay 16] [--runs 3]`
//
// Runs `window.__resizeProbe.run(...)` (apps/agent-harness-app/src/lib/ResizeProbe.ts) in a RUNNING desktop app and prints each report as one JSON line.
// It attaches through the WebView2 remote-debugging port (scripts/golden/Cdp.ts). It starts nothing and stops nothing: the app must already run with
// `WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS=--remote-debugging-port=<port>` in the environment of `bun run app:desktop:parallel -- --name <slug>` (docs/APP.md, "Resize probe").
// Every wait has a limit and ends with `STALE: <step>`.
import { connectCdp, findPage } from "./golden/Cdp";

const RUN_LIMIT_MS = 120_000;
const POLL_MS = 250;
const TARGETS = ["left", "right", "dock"] as const;

export type ProbeArgs = { readonly port: number; readonly target: (typeof TARGETS)[number]; readonly distancePx: number; readonly steps: number; readonly stepDelayMs: number; readonly runs: number };

/** Parse the flags; throws a message naming the bad one. */
export function parseArgs(argv: readonly string[]): ProbeArgs {
  const flag = (name: string, fallback?: string): string => {
    const at = argv.indexOf(`--${name}`);
    const value = at >= 0 ? argv[at + 1] : fallback;
    if (value === undefined) throw new Error(`--${name} is required`);
    return value;
  };
  const number = (name: string, fallback: string): number => {
    const value = Number(flag(name, fallback));
    if (!Number.isFinite(value) || value <= 0) throw new Error(`--${name} must be a positive number`);
    return value;
  };
  const target = flag("target", "left") as ProbeArgs["target"];
  if (!TARGETS.includes(target)) throw new Error(`--target must be one of ${TARGETS.join(", ")}`);
  return { port: number("port", ""), target, distancePx: number("distance", "200"), steps: number("steps", "60"), stepDelayMs: number("delay", "16"), runs: number("runs", "3") };
}

/** The expression that starts one run and keeps its outcome on the window (the CDP helper does not await promises). */
export function startExpression(args: ProbeArgs): string {
  const options = JSON.stringify({ target: args.target, distancePx: args.distancePx, steps: args.steps, stepDelayMs: args.stepDelayMs });
  return `(() => { window.__resizeProbeLast = undefined; window.__resizeProbe.run(${options}).then((r) => { window.__resizeProbeLast = { ok: r }; }, (e) => { window.__resizeProbeLast = { error: String(e) }; }); return true; })()`;
}

async function main(): Promise<void> {
  const args = parseArgs(process.argv.slice(2));
  const page = await findPage(args.port);
  if (page === undefined) throw new Error(`STALE: no page on debugging port ${args.port}`);
  const session = await connectCdp(page);
  try {
    for (let run = 1; run <= args.runs; run += 1) {
      await session.evaluate(startExpression(args));
      const until = Date.now() + RUN_LIMIT_MS;
      for (;;) {
        const outcome = (await session.evaluate("window.__resizeProbeLast ?? null")) as { ok?: unknown; error?: string } | null;
        if (outcome?.error !== undefined) throw new Error(outcome.error);
        if (outcome?.ok !== undefined) {
          console.log(JSON.stringify({ run, target: args.target, ...(outcome.ok as object) }));
          break;
        }
        if (Date.now() > until) throw new Error(`STALE: run ${run} did not finish in ${RUN_LIMIT_MS} ms`);
        await new Promise((resolve) => setTimeout(resolve, POLL_MS));
      }
    }
  } finally {
    session.close();
  }
}

if (import.meta.main) {
  main().catch((error: unknown) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
