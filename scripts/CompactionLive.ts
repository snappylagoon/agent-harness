/**
 * Live test of compaction: mock agents on real Claude Haiku 5.5 (Bedrock, the AWS profile apex-dev only) with a
 * declared 16k window. Real Haiku accepts more, so this script fails every call that reports more input than that.
 *
 *   bun run test:compaction-live [--offline] [--mode=window|every_tokens] [--only=a,b] [--model=<provider:offering>]
 *                                [--max-calls=60] [--max-total-calls=400] [--turn-timeout=180] [--dump=<folder>]
 *
 * --dump writes every model request and reply to <folder>/<scenario>.jsonl.
 * --offline runs the same scenarios on a scripted model: no AWS, no cost.
 * What the new compaction can change is in scripts/compaction-live/Integration.ts.
 * Exit code: 0 all passed, 1 a check failed, 2 the run could not start. PENDING checks do not fail the run.
 */
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import type { IAiGenerator } from "@agent-harness/core/Execution";

import { bedrockClient, isolateCredentials } from "./compaction-live/Bedrock";
import { compactionSettings, TRIGGER_MODES } from "./compaction-live/Integration";
import { Meter, WINDOW_TOKENS } from "./compaction-live/Meter";
import { SCENARIOS } from "./compaction-live/Scenarios";
import { ScriptedCompactionModel } from "./compaction-live/Scripted";
import { openWorld } from "./compaction-live/World";

const PROFILE = "apex-dev";
const REGION = "eu-west-1";
const INFERENCE_PROFILE = "eu.anthropic.claude-haiku-5-5";
const DEFAULT_MODEL = `bedrock-eu:${INFERENCE_PROFILE}`;
const PRICE = { input: 0.11e-6, output: 0.55e-6 };

const args = process.argv.slice(2);
const flag = (name: string): string | undefined => args.find((arg) => arg.startsWith(`--${name}=`))?.slice(name.length + 3);
const offline = args.includes("--offline");
const mode = TRIGGER_MODES.find((one) => one === (flag("mode") ?? "window"));
const only = flag("only")?.split(",");
const model = offline ? "test:scripted" : (flag("model") ?? DEFAULT_MODEL);
const maxCalls = Number(flag("max-calls") ?? 60);
const turnSeconds = Number(flag("turn-timeout") ?? 180);
const dumpFolder = flag("dump");
if (dumpFolder !== undefined) {
  mkdirSync(dumpFolder, { recursive: true });
}
const budget = { left: Number(flag("max-total-calls") ?? 400) };
const unknown = (only ?? []).filter((name) => !SCENARIOS.some((scenario) => scenario.name === name));
if (mode === undefined || unknown.length > 0) {
  console.error(`usage: bun scripts/CompactionLive.ts [--offline] [--mode=${TRIGGER_MODES.join("|")}] [--only=${SCENARIOS.map((one) => one.name).join(",")}]`);
  process.exit(2);
}

const started = Date.now();
const log = (line: string): void => console.log(`[${((Date.now() - started) / 1000).toFixed(1)}s] ${line}`);
const temp = mkdtempSync(join(tmpdir(), "compaction-live-"));

async function aws(...command: string[]): Promise<{ code: number; out: string }> {
  const proc = Bun.spawn(["aws", ...command, "--profile", PROFILE], { stdout: "pipe", stderr: "pipe", stdin: "ignore" });
  const timer = setTimeout(() => {
    console.error(`STALE: aws ${command.slice(0, 2).join(" ")}`);
    proc.kill();
  }, 40_000);
  const [out, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited]);
  clearTimeout(timer);
  return { code, out };
}

async function liveClient(): Promise<IAiGenerator | null> {
  isolateCredentials(PROFILE);
  if ((await aws("sts", "get-caller-identity", "--query", "Account", "--output", "text")).code !== 0) {
    console.error(`The AWS login of the profile ${PROFILE} is not valid. Run: aws sso login --profile ${PROFILE}  (or use --offline)`);
    return null;
  }
  const offering = model.slice(model.indexOf(":") + 1);
  const listed = await aws("bedrock", "list-inference-profiles", "--region", REGION, "--query", "inferenceProfileSummaries[].inferenceProfileId", "--output", "text");
  if (listed.code !== 0 || !listed.out.split(/\s+/).includes(offering)) {
    console.error(`Bedrock in ${REGION} does not list the inference profile ${offering} for ${PROFILE}`);
    return null;
  }
  log(`Bedrock lists ${offering} for ${PROFILE} in ${REGION}`);
  return bedrockClient({ folder: temp, profile: PROFILE, region: REGION, offering });
}

async function within<T>(step: string, work: PromiseLike<T>, seconds: number, onStale: () => void = () => undefined): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const stale = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      console.error(`STALE: ${step} (no result after ${seconds}s)`);
      onStale();
      reject(new Error(`STALE: ${step}`));
    }, seconds * 1000);
  });
  try {
    return await Promise.race([work, stale]);
  } finally {
    clearTimeout(timer);
  }
}

const live = offline ? null : await liveClient();
if (!offline && live === null) {
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 });
  process.exit(2);
}
const settings = compactionSettings(mode);
log(`${offline ? "offline (scripted model)" : model}, declared window ${WINDOW_TOKENS}, mode ${mode}`);
if (!settings.built) {
  log("the new compaction settings are not accepted: today's compaction runs, and the record checks are PENDING");
}

type Result = { scenario: string; name: string; status: "PASS" | "FAIL" | "PENDING"; detail: string };
const results: Result[] = [];
const totals = { input: 0, output: 0 };

for (const scenario of SCENARIOS.filter((one) => only === undefined || only.includes(one.name))) {
  const tagged = (line: string): void => log(`${scenario.name}: ${line}`);
  const meter = new Meter(maxCalls, budget, tagged, dumpFolder === undefined ? null : join(dumpFolder, `${scenario.name}.jsonl`));
  const add = (name: string, status: Result["status"], detail: string): void => {
    results.push({ scenario: scenario.name, name, status, detail });
    tagged(`${status} ${name}${detail === "" ? "" : ` (${detail})`}`);
  };
  tagged("START");
  let world: Awaited<ReturnType<typeof openWorld>> | null = null;
  try {
    const client = meter.wrap(live ?? new ScriptedCompactionModel());
    world = await within("open the world", openWorld({ path: ":memory:", model, client, settings, delegates: scenario.delegates ?? false }), 60);
    await within(
      scenario.name,
      scenario.run({
        world,
        meter,
        log: tagged,
        check: (name, ok, detail = "") => add(name, ok ? "PASS" : "FAIL", detail),
        recordCheck: (name, ok, detail = "") => add(name, settings.built ? (ok ? "PASS" : "FAIL") : "PENDING", detail),
        within: (step, work, onStale) => within(`${scenario.name}: ${step}`, work, turnSeconds, onStale),
      }),
      turnSeconds * 6,
    );
  } catch (error) {
    add("the scenario runs to its end", "FAIL", error instanceof Error ? error.message.slice(0, 300) : String(error));
  }
  add("no call over the declared window", meter.violations.length === 0 ? "PASS" : "FAIL", meter.violations[0] ?? "");
  add("the call cap was not reached", meter.capped === 0 ? "PASS" : "FAIL", meter.capped === 0 ? "" : `${meter.capped} calls refused`);
  tagged(`calls: ${meter.summary()}`);
  for (const call of meter.calls) {
    totals.input += call.input;
    totals.output += call.output;
  }
  await within("close the world", world?.close() ?? Promise.resolve(), 30).catch((error) => tagged(`close: ${String(error)}`));
}

const count = (status: Result["status"]): number => results.filter((one) => one.status === status).length;
log(`PASS ${count("PASS")}  FAIL ${count("FAIL")}  PENDING ${count("PENDING")}`);
for (const one of results.filter((result) => result.status === "FAIL")) {
  log(`FAILED ${one.scenario}: ${one.name} ${one.detail}`);
}
if (!offline) {
  log(`tokens in=${totals.input} out=${totals.output}, about $${(totals.input * PRICE.input + totals.output * PRICE.output).toFixed(3)}`);
}
Bun.gc(true);
try {
  rmSync(temp, { recursive: true, force: true, maxRetries: 5, retryDelay: 400 });
} catch {
  log(`left the temp folder ${temp}`);
}
process.exit(count("FAIL") > 0 ? 1 : 0);
