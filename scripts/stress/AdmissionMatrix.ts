// Resource microbenchmark. Real admission and SQLite operations, simulated model and Git service time.
import { Database } from "bun:sqlite";
import { AiTreeSlots, isTreeFull, maxLiveSubagentsPerTree } from "@agent-harness/agent/LaunchLimits";
import { AiSlots, defaultRunningSubagents, maxModelStreams, modelStreamSlots, raiseHostLimits } from "@agent-harness/agent/Slots";
import { modelAdmission } from "@agent-harness/agent/ModelAdmission";
import { GitClass, GitPriority, GitScheduler } from "@agent-harness/plugin-projects/GitScheduler";
import { ConnectionTransactions } from "@agent-harness/storage/orm/mikro/Unit";

const now = () => performance.now();
const round = (n: number) => Math.round(n * 10) / 10;
const percentiles = (values: number[]) => {
  values.sort((a,b) => a-b);
  return [0.5, 0.95, 0.99].map(q => round(values[Math.ceil(values.length*q)-1] ?? 0));
};

async function run(mode: string, count: number, parents: number, cancel: boolean) {
  // Keep the original primitive comparison reproducible after changing tree defaults.
  raiseHostLimits({ maxLiveSubagentsPerTree: 16, ...(mode === "legacy" ? {runningSubagents:3, modelStreams:4} : mode === "fixed" ? {runningSubagents:16, modelStreams:16} : {}) });
  const db = new Database(":memory:");
  db.run("CREATE TABLE work (job_id INTEGER PRIMARY KEY, parent_id INTEGER)");
  const write = db.prepare("INSERT INTO work VALUES (?,?)");
  const connection = new ConnectionTransactions();
  const trees = new AiTreeSlots();
  const pools = Array.from({length:parents}, (_,i) => new AiSlots("bench:" + i));
  const git = new GitScheduler();
  const stop = new AbortController();
  const signal = stop.signal;
  const wait: number[] = [], models: number[] = [], lease: number[] = [], gitWait: number[] = [], lag: number[] = [], approvals: number[] = [];
  let refused = 0, canceled = 0, peak = 0, held = 0, executing = 0, depth = 0, queued = 0;
  let first = Infinity, peakStreams = 0, failed = 0;
  const byProvider = [0,0], peakProvider = [0,0];
  const cpu = process.cpuUsage();
  const start = now();
  let tick = start;
  const pulse = setInterval(() => {const t = now(); lag.push(Math.max(0, t-tick-10)); tick = t;}, 10);
  let stopAt = 0;
  const timer = cancel ? setTimeout(() => {stopAt=now(); stop.abort();}, 8) : undefined;
  const tasks = Array.from({length:count}, async (_,i) => {
    const parent = i % parents;
    const tree = trees.reserve(String(parent),maxLiveSubagentsPerTree());
    if (isTreeFull(tree)) {refused++; return;}
    const pool = pools[parent]!;
    const pending = pool.acquire(defaultRunningSubagents(),signal);
    queued = Math.max(queued, pools.reduce((n,one)=>n+one.waiting,0));
    const slot = await pending;
    if (!slot) {tree.release(); canceled++; return;}
    first = Math.min(first,now()-start);
    peak = Math.max(peak,++held);
    try {
      const provider = i%2;
      const window = modelAdmission("mock" + provider + ":model");
      const stream = await (window?.acquire(signal) ?? modelStreamSlots.acquire(maxModelStreams(),signal));
      if (!stream) {canceled++;return;}
      const started = now();
      wait.push(started-start);
      peakStreams = Math.max(peakStreams,++executing);
      byProvider[provider]!++;
      peakProvider[provider] = Math.max(peakProvider[provider]!,byProvider[provider]!);
      try { await Bun.sleep(provider ? 15 : 30); } finally {
        models.push(now()-started);
        byProvider[provider]!--;
        executing--;
        stream.release();
      }
      if (signal.aborted) {canceled++; return;}
      const gitAt = now();
      const scheduled = git.schedule({cls:GitClass.General,priority:GitPriority.Normal,write:false},signal);
      depth = Math.max(depth,git.depth());
      const release = await scheduled;
      gitWait.push(now()-gitAt);
      try { await Bun.sleep(4); } finally {release();}
      const queuedAt = now();
      const unlock = await connection.acquire(signal,"child");
      lease.push(now()-queuedAt);
      try { write.run(i,parent); } finally {unlock();}
    } catch (error) {
      if(signal.aborted) canceled++;
      else {failed++; console.error(error);}
    } finally { held--;slot.release();tree.release(); }
  });
  const control = Array.from({length:5},async (_,i) => {
    const due = start + 5 + i*10;
    await Bun.sleep(Math.max(0,due-now()));
    const unlock = await connection.acquire(undefined,"approval-probe");
    try { db.query("SELECT COUNT(*) FROM work").get(); } finally { unlock(); }
    approvals.push(now()-due);
  });
  try {
    await Promise.all(tasks);
    const drained = now();
    await Promise.all(control);
    const total = drained-start;
    const result = db.query("SELECT COUNT(*) AS done, SUM(parent_id != job_id % ?) AS wrong FROM work").get(parents) as {done:number;wrong:number|null};
    if (failed || result.wrong || result.done+canceled+refused!==count || held || git.depth() || modelStreamSlots.running || modelStreamSlots.waiting || pools.some(p=>p.running||p.waiting)) throw Error("incomplete drain");
    const usage = process.cpuUsage(cpu);
    console.log(JSON.stringify({mode,count,parents,cancel,accepted:count-refused,refused,queued,peak,peakStreams,peakProvider,done:result.done,canceled,failed,
      elapsed:round(total),first:round(first),perSecond:round(1000*result.done/total),wait:percentiles(wait),models:percentiles(models),
      gitDepth:depth,gitWait:percentiles(gitWait),lease:percentiles(lease),control:percentiles(approvals),lag:percentiles(lag),
      drainAfterCancel:stopAt?round(drained-stopAt):null,cpuMs:round((usage.system+usage.user)/1000),rssMiB:round(process.memoryUsage.rss()/1048576)}));
  } finally { clearInterval(pulse);clearTimeout(timer);db.close(); }
}

const deadline = setTimeout(()=>{console.error("STALE: admission matrix");process.exit(1);},120000);
try {
  for (const mode of ["legacy","fixed","adaptive"]) {
    for (const n of [1,3,9,16,32,64,100,256]) {
      await run(mode,n,1,false);
      await run(mode,n,Math.max(2,Math.ceil(n/9)),false);
    }
    await run(mode,256,32,true);
  }
} finally {clearTimeout(deadline);raiseHostLimits();}
