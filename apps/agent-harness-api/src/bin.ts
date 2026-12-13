#!/usr/bin/env bun
import { PREFLIGHT_NOT_TOLERATED_EXIT, PreflightNotToleratedError } from "./Preflight";
import { killChildrenOnExit } from "@agent-harness/host";

import { serve } from "./Serve";

try {
  const running = await serve(process.argv.slice(2));
  if (running !== null) {
    if (running.host.describe().terminals) {
      // every process the engine starts (the shells of terminals, and what they start) dies with it, however it ends: a Windows Job Object, a no-op elsewhere
      killChildrenOnExit();
    }
    // signals are a convenience: they are not how a parent stops its child on Windows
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
