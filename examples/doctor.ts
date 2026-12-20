import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { UnknownSettingError, createHost, renderReport } from "@agent-harness/host";

const args = process.argv.slice(2);
const option = (name: string): string | undefined => {
  const at = args.indexOf(name);
  return at === -1 ? undefined : args[at + 1];
};
const given = args.find((arg, at) => !arg.startsWith("--") && !args[at - 1]?.startsWith("--"));
const plugins = given ?? join(import.meta.dir, "..", "config", "plugins.consumer.yaml");
if (given === undefined) {
  mkdirSync("data", { recursive: true });
}

const host = await createHost({ plugins, baseUrl: import.meta.url, polling: { heartbeatSeconds: 0 } });
try {
  const key = option("--explain");
  if (key === undefined) {
    console.log(renderReport(await host.doctor()));
  } else {
    console.log(JSON.stringify(await host.explain(key, { sessionType: option("--type") ?? "chat" }), null, 2));
  }
} catch (error) {
  if (!(error instanceof UnknownSettingError)) {
    throw error;
  }
  console.error(error.message);
  process.exitCode = 1;
} finally {
  await host.dispose();
}
