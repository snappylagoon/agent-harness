import { desktopArguments, desktopRows } from "./DesktopProfile";
import { bundledOptions } from "./Modules";
import { serve } from "./Serve";
import { join } from "node:path";

declare const __DEV_AWS__: string | undefined;
if (typeof __DEV_AWS__ === "string" && __DEV_AWS__ !== "") {
  const [profile, home] = __DEV_AWS__.split("\n");
  if (profile) process.env["AWS_PROFILE"] = profile;
  if (home) process.env["USERPROFILE"] = home;
}

declare const __DEFAULT_AGENT_MODEL__: string | undefined;
const defaultAgentModel = typeof __DEFAULT_AGENT_MODEL__ === "string" && __DEFAULT_AGENT_MODEL__ !== "" ? __DEFAULT_AGENT_MODEL__ : "deepseek:deepseek-flash";

try {
  const input = desktopArguments(process.argv.slice(2), import.meta.dir);
  const running = await serve(input.args, process.env, line => console.log(line), {
    ...bundledOptions(),
    defaultPlugins: () => desktopRows(input.data, import.meta.dir) as never,
    defaultAgentModel,
    sessionHookScripts: join(input.data, "session-hook-scripts.json"),
  });
  if (running) {
    for (const signal of ["SIGINT", "SIGTERM"] as const) process.on(signal, () => void running.server.stop());
    await running.server.closed;
  }
} catch {
  console.error("managed_desktop_engine_refused"); process.exitCode = 1;
}
