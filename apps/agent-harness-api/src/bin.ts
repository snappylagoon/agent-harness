#!/usr/bin/env bun
import { PREFLIGHT_NOT_TOLERATED_EXIT, PreflightNotToleratedError } from "./Preflight";
import { killChildrenOnExit } from "@agent-harness/host";

import { serve } from "./Serve";

try {
  const running = await serve(process.argv.slice(2));
  if (running !== null) {
    if (running.host.describe().terminals) {
      killChildrenOnExit();
    }
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.on(signal, () => void running.server.stop());
    }
    await running.server.closed;
  }
  process.exit(0);
} catch (error) {
  if (error instanceof PreflightNotToleratedError) {
    process.exit(PREFLIGHT_NOT_TOLERATED_EXIT);
  }
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
