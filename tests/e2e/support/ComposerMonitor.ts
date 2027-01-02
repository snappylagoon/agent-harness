import { randomUUID } from "node:crypto";
import { join } from "node:path";
import { ROOT, sleep } from "./Uia";

const Phase = { Starting: "starting", Watching: "watching", Quitting: "quitting", ExitObserved: "exit-observed", Stopped: "stopped", Failed: "failed" } as const;
type Phase = typeof Phase[keyof typeof Phase];

/** A continuously running, read-only observer of only the attested test HWND. */
export async function watchComposerErrors(pid: string, scope: Record<string, string>) {
  const run = randomUUID().replaceAll("-", ""), pipe = `agha-composer-${run}`;
  let observerBirth = "";
  const keys = ["AppPath", "AppStartedAt", "WindowHandle", "BrowserPid", "BrowserStartedAt"];
  const child = Bun.spawn(["powershell", "-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File",
    join(ROOT, "scripts/browser-live/WatchComposerErrors.ps1"), "-AppPid", pid, "-ParentId", String(process.pid), "-ObserverPipe", pipe, "-ObserverRun", run,
    ...keys.flatMap(key => [`-${key}`, scope[key]!])], { cwd: ROOT, stdin: "pipe", stdout: "pipe", stderr: "pipe", windowsHide: true });
  let phase: Phase = Phase.Starting;
  const phaseNow = (): Phase => phase;
  let observedAt = Date.now();
  const fail = (): void => { phase = Phase.Failed; if (child.exitCode === null) child.kill(); };
  // Revoke the pipe while a driver call is pending, not merely when it returns.
  const watchdog = setInterval(() => {
    if ((phaseNow() === Phase.Watching || phaseNow() === Phase.Quitting) && Date.now() - observedAt > 3000) fail();
  }, 100);
  const drain = async (stream: ReadableStream<Uint8Array>, errors: boolean) => {
    let pending = "", bytes = 0;
    for await (const chunk of stream) {
      bytes += chunk.length;
      if (bytes > 65536 || errors) { fail(); return; }
      pending += new TextDecoder().decode(chunk);
      let at: number;
      while ((at = pending.indexOf("\n")) >= 0) {
        const line = pending.slice(0, at).trimEnd(); pending = pending.slice(at + 1);
        if (line.startsWith("COMPOSER_MONITOR ready ") && phaseNow() === Phase.Starting) {
          const receipt = JSON.parse(line.slice("COMPOSER_MONITOR ready ".length)) as { run?: string; birth?: string };
          if (receipt.run !== run || typeof receipt.birth !== "string" || !/^[1-9][0-9]{9,19}$/.test(receipt.birth)) { fail(); return; }
          observerBirth = receipt.birth; phase = Phase.Watching; observedAt = Date.now();
        }
        else if (line === "COMPOSER_MONITOR exited" && phaseNow() === Phase.Quitting) phase = Phase.ExitObserved;
        else if (line === "COMPOSER_MONITOR pulse" && (phaseNow() === Phase.Watching || phaseNow() === Phase.Quitting)) observedAt = Date.now();
        else fail();
      }
    }
    if (pending) fail();
  };
  const streams = Promise.all([drain(child.stdout, false), drain(child.stderr, true)]).catch(fail);
  const ended = child.exited.then(async code => {
    await streams;
    phase = code === 0 && phaseNow() === Phase.ExitObserved ? Phase.Stopped : Phase.Failed;
  }).catch(fail).finally(() => clearInterval(watchdog));
  const healthy = (): void => {
    if ((phaseNow() !== Phase.Watching && phaseNow() !== Phase.Quitting) || Date.now() - observedAt > 3000) {
      fail(); throw new Error("Window error observer unavailable or observed an error");
    }
  };
  const until = Date.now() + 12_000;
  while (phaseNow() === Phase.Starting && Date.now() < until) await sleep(50);
  try { healthy(); } catch (error) { if (child.exitCode === null) child.kill(); throw error; }
  return {
    healthy,
    authority: { ObserverPipe: pipe, ObserverRun: run, ObserverPid: String(child.pid), ObserverStartedAt: observerBirth },
    beginQuit() { healthy(); phase = Phase.Quitting; child.stdin.write("QUIT\n"); void child.stdin.end(); },
    async finish() {
      const limit = Date.now() + 5_000;
      while (phaseNow() !== Phase.Stopped && phaseNow() !== Phase.Failed && Date.now() < limit) await sleep(50);
      if (phaseNow() !== Phase.Stopped) { if (child.exitCode === null) child.kill(); throw new Error("Window observer did not confirm clean app exit"); }
      await ended;
    },
    stop() { clearInterval(watchdog); if (child.exitCode === null) fail(); },
  };
}
