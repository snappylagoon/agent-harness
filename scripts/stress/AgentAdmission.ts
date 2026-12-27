// Isolated session benchmark. The worker's libSQL files are removed after its handles close.
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { defaultRunningSubagents, maxModelStreams, raiseHostLimits } from "@agent-harness/agent/Slots";

async function wave(parents: number, children: number, delay: number) {
  const { answer, ann, delegateAgent, ScriptedGenerator, subAgentWorld, toolCall, childrenOfLead } = await import("../../tests/sessions/SubAgentSupport");
  const { generate } = await import("@agent-harness/sessions/services/SessionGeneration");
  const { listJobs } = await import("@agent-harness/sessions/services/SessionJobs");
  let active = 0, peak = 0, calls = 0;
  const starts: number[] = [];
  const lag: number[] = [];
  class Probe extends ScriptedGenerator {
    async enter() {
      calls++;
      peak = Math.max(peak, ++active);
      starts.push(performance.now());
      try { await Bun.sleep(delay); } finally { active--; }
    }
    override async *stream(...args: Parameters<InstanceType<typeof ScriptedGenerator>["stream"]>) {
      await this.enter();
      yield* super.stream(...args);
    }
    override async generate(...args: Parameters<InstanceType<typeof ScriptedGenerator>["generate"]>) {
      await this.enter();
      return super.generate(...args);
    }
  }
  const worlds = await Promise.all(Array.from({ length: parents }, async (_, p) => {
    const child = new Probe(...Array.from({ length: children }, () => answer("done")));
    const tools = Array.from({ length: children }, (_, i) => toolCall("explorer", { id: "c" + i, input: { task: "inspect " + p + "-" + i } }));
    const first = tools[0]!;
    const batch = { ...first, message: { ...first.message, content: tools.flatMap(t => t.message.content) } };
    return subAgentWorld([batch, answer("started")], () => [{
      name: "explorer", description: "probe", agent: delegateAgent("explorer", child),
      background: true, maxRunning: defaultRunningSubagents(),
    }]);
  }));
  const start = performance.now();
  let tick = start;
  const sampler = setInterval(() => {
    const now = performance.now();
    lag.push(Math.max(0, now - tick - 10));
    tick = now;
  }, 10);
  try {
    const totals = await Promise.all(worlds.map(async world => {
      const sessionId = world.session.id;
      const out = await generate(world.env, { caller: ann, sessionId, message: "go" });
      await world.uow.commit();
      const count = (await childrenOfLead(world)).length;
      if (!count) throw new Error("No children: " + out.turn.state);
      while (performance.now() - start < 45000) {
        const jobs = await listJobs(world.env, { caller: ann, sessionId });
        await world.uow.commit();
        if (jobs.length === count && jobs.every(j => j.state !== "running")) {
          return { count, ok: jobs.filter(j => j.state === "succeeded").length };
        }
        await Bun.sleep(50);
      }
      throw new Error("STALE: child completion");
    }));
    if (calls !== parents * children || totals.some(t => t.count !== children || t.ok !== children)) {
      throw new Error("Unexpected wave totals " + JSON.stringify({ calls, totals }));
    }
    lag.sort((a,b) => a-b);
    console.log(JSON.stringify({ parents, children, delay, parentLimit: defaultRunningSubagents(), streams: maxModelStreams(),
      totals, calls, peak, firstMs: Math.round(starts[0]! - start), elapsedMs: Math.round(performance.now()-start),
      lagP95: Math.round(lag[Math.ceil(lag.length*.95)-1] ?? 0), lagMax: Math.round(lag.at(-1) ?? 0) }));
  } finally { clearInterval(sampler); }
}

if (process.argv[2] === "--worker") {
  const mode = process.argv[3];
  if (mode === "fixed") raiseHostLimits({runningSubagents:16,modelStreams:16});
  if (mode === "legacy") raiseHostLimits({runningSubagents:3,modelStreams:4});
  await wave(Number(process.argv[4]), Number(process.argv[5]), Number(process.argv[6]));
} else {
  const started = Date.now();
  for (const mode of process.argv.slice(2).length ? process.argv.slice(2) : ["legacy", "fixed", "default"]) {
    for (const parents of [1,2]) {
      const root = mkdtempSync(join(tmpdir(), "assignment-wave-"));
      const progress = () => console.log(mode, parents, "parents", Math.round((Date.now()-started)/1000), "s");
      progress();
      const beat = setInterval(progress, 10000);
      try {
        const child = Bun.spawn([process.execPath, import.meta.path, "--worker", mode, String(parents), "9", process.env.WAVE_DELAY_MS ?? "1200"], {
          env: {...process.env, STORAGE_URL: "libsql:" + root.replaceAll("\\","/")}, stdout:"inherit",stderr:"inherit",windowsHide:true
        });
        const timeout = setTimeout(()=>{console.error("STALE: wave"); child.kill();},60000);
        try { if (await child.exited !== 0) throw new Error("wave failed"); } finally {clearTimeout(timeout);}
      } finally {
        clearInterval(beat);
        rmSync(root,{recursive:true,force:true,maxRetries:5,retryDelay:200});
      }
    }
  }
}
