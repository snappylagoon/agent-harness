import { mkdirSync } from "node:fs";
import { join } from "node:path";

import { UnknownSettingError, createHost, renderReport } from "@agent-harness/host";

// What a deployment is made of, and why a setting has its value. A read: opens the host on the plugins file (its store is
// created if missing), runs no loop, calls no model.
//
//   bun run doctor [plugins.yaml] [--explain operations.memory.operations.recall.options.min_relevance] [--type chat]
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
  // the host options of a program (agent, embedding) are not in the file: the report says what the file alone makes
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
