/** Native-pinned normal desktop entry; no acceptance setup, provider fallback or job execution. */
import { desktopArguments, desktopRows } from "./DesktopProfile";
import { bundledOptions } from "./Modules";
import { serve } from "./Serve";
import { join } from "node:path";

declare const __DEV_AWS__: string | undefined;
// Opt-in dev build only: the engine starts with a cleared environment, so the AWS SSO profile and the home folder that holds
// ~/.aws are restored here from values baked in at build time. Empty (the default) leaves the environment untouched.
if (typeof __DEV_AWS__ === "string" && __DEV_AWS__ !== "") {
  const [profile, home] = __DEV_AWS__.split("\n");
  if (profile) process.env["AWS_PROFILE"] = profile;
  if (home) process.env["USERPROFILE"] = home;
}

try {
  const input = desktopArguments(process.argv.slice(2), import.meta.dir);
  const running = await serve(input.args, process.env, line => console.log(line), {
    ...bundledOptions(),
    defaultPlugins: () => desktopRows(input.data, import.meta.dir) as never,
    defaultAgentModel: "deepseek:deepseek-flash",
    sessionHookScripts: join(input.data, "session-hook-scripts.json"),
  });
  if (running) {
    for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void running.server.stop());
    await running.server.closed;
  }
} catch {
  // Provider values, arbitrary host errors and native references never enter launcher diagnostics.
  console.error("managed_desktop_engine_refused"); process.exitCode = 1;
}
