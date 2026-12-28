import { parseArgs, runRelease } from "@agent-harness/plugin-lint/PluginRelease";

export * from "@agent-harness/plugin-lint/PluginRelease";

async function main(): Promise<void> {
  const options = parseArgs(process.argv.slice(2));
  let step = "release";
  const timer = setTimeout(() => {
    console.error(`STALE: ${step}`);
    process.exit(1);
  }, options.timeoutSeconds * 1000);
  try {
    await runRelease(options, (line) => {
      step = line;
      console.log(line);
    });
  } finally {
    clearTimeout(timer);
  }
}

if (import.meta.main) {
  main().catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  });
}
