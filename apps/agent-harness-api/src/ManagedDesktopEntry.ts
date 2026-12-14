/** Native-pinned normal desktop entry; no acceptance setup, provider fallback or job execution. */
import { desktopArguments, desktopRows } from "./DesktopProfile";
import { bundledOptions } from "./Modules";
import { serve } from "./Serve";

try {
  const input = desktopArguments(process.argv.slice(2), import.meta.dir);
  const running = await serve(input.args, process.env, line => console.log(line), {
    ...bundledOptions(),
    defaultPlugins: () => desktopRows(input.data, import.meta.dir) as never,
    defaultAgentModel: "deepseek:deepseek-flash",
  });
  if (running) {
    for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void running.server.stop());
    await running.server.closed;
  }
} catch {
  // Provider values, arbitrary host errors and native references never enter launcher diagnostics.
  console.error("managed_desktop_engine_refused"); process.exitCode = 1;
}
