import { configureHostLog, flushHostLog } from "@agent-harness/core/HostLog";
import { startStallWatchdog } from "@agent-harness/core/StallWatchdog";
import { syncCall } from "@agent-harness/core/SyncCalls";

const [dir, busyArg] = process.argv.slice(2) as [string, string];
const busyMs = Number(busyArg);
configureHostLog({ dir });
const stop = startStallWatchdog({ logFile: `${dir}/host.log`, heartbeatMs: 50, thresholdMs: 300, env: {} });
await new Promise((done) => setTimeout(done, 400));
if (busyMs > 0) {
  syncCall("test.busy", () => {
    const end = performance.now() + busyMs;
    while (performance.now() < end) {
    }
  });
}
await new Promise((done) => setTimeout(done, 600));
stop();
flushHostLog();
process.exit(0);
