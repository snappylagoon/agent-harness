#!/usr/bin/env bun
// The compiled entry (docs/COMPILED_BUILD.md): the API program with every plugin module bundled and handed to the host, the desktop
// app's sidecar and the standalone `agent-harness-api` binary. The launch token comes from AGENT_HARNESS_LAUNCH_TOKEN, the data folder from
// `--data` or AGENT_HARNESS_DATA_DIR (default `./data`). With no plugins file it runs the consumer set (config/plugins.consumer.yaml:
// scripted provider, libSQL file under the data folder, builtin tools). It stops when standard input closes, on `POST /api/v1/harness/shutdown`, and on a signal.
// No `import.meta.main` guard: it is not reliable in a bundle with a second entry.
import { consumerRows } from "./ConsumerPlugins";
import { bundledOptions } from "./Modules";
import { serve } from "./Serve";

try {
  // standard input closing is how the app stops its child: on by default for the sidecar
  process.env["AGENT_HARNESS_EXIT_ON_STDIN_CLOSE"] ??= "1";
  const running = await serve(process.argv.slice(2), process.env, (line) => console.log(line), {
    ...bundledOptions(),
    defaultAgentModel: "fake:scripted",
    defaultPlugins: (dir) => consumerRows(dir) as never,
  });
  if (running !== null) {
    for (const signal of ["SIGINT", "SIGTERM"] as const) {
      process.on(signal, () => void running.server.stop());
    }
    await running.server.closed;
  }
  process.exit(0);
} catch (error) {
  console.error(error instanceof Error ? error.message : String(error));
  process.exit(1);
}
