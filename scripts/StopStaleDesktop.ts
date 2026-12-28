import { checkLocalDesktopRegistration, stopStaleDesktop } from "../apps/agent-harness-app/scripts/StopStaleDesktop";

export * from "../apps/agent-harness-app/scripts/StopStaleDesktop";

if (import.meta.main) {
  try {
    const registrationOnly = process.argv.includes("--registration");
    checkLocalDesktopRegistration();
    if (registrationOnly) process.exit(process.exitCode ?? 0);
    const { stopped, failed } = stopStaleDesktop();
    console.log(stopped.length === 0 ? "desktop: nothing left over from an earlier run" : `desktop: stopped what an earlier run left: ${stopped.map((one) => `${one.name} (${one.id})`).join(", ")}`);
    for (const one of failed) {
      console.warn(`desktop: could not stop ${one.process.name} (${one.process.id}): ${one.why}`);
    }
    if (failed.length > 0) process.exitCode = 1;
  } catch (error) {
    console.warn(`desktop: ${error instanceof Error ? error.message : String(error)}`);
    process.exitCode = 1;
  }
}
