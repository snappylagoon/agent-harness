import { join, resolve } from "node:path";
import { mkdirSync, writeFileSync } from "node:fs";

import { ProbeVerdict, probeModel } from "@agent-harness/core/bindings/anthropic/Probe";
import type { ProbedCapabilities } from "@agent-harness/core/bindings/anthropic/Probe";
import {
  DEFAULT_GATEWAY_BASE_URL,
  GatewaySecretProvider,
  OUTSYSTEMS_GATEWAY_ID,
  GATEWAY_SCHEME,
  fetchGatewayModels,
  gatewayModelsCacheFile,
  readGatewayModelsCache,
  writeGatewayModelsCache,
} from "@agent-harness/plugin-secrets/Gateway";

import { resolveTokenFile } from "./GatewayLogin";

type Row = { id: string; name: string; capabilities: ProbedCapabilities; errors: Record<string, string> };

const argv = process.argv.slice(2);
const flag = (name: string): string | undefined => {
  const at = argv.findIndex((arg) => arg === name || arg.startsWith(`${name}=`));
  if (at < 0) return undefined;
  return argv[at]!.includes("=") ? argv[at]!.slice(name.length + 1) : argv[at + 1];
};

async function main(): Promise<void> {
  const tokenFile = resolveTokenFile(argv);
  const cacheFile = gatewayModelsCacheFile(tokenFile);
  const provider = new GatewaySecretProvider({ tokenFile });
  const token = await provider.resolve({ scheme: GATEWAY_SCHEME, path: OUTSYSTEMS_GATEWAY_ID } as never);
  if (!token) throw new Error("not signed in: run `bun run gateway:login` first");
  const concurrency = Number(flag("--concurrency") ?? 4);
  const only = flag("--only")?.split(",");
  const limit = Number(flag("--limit") ?? Infinity);

  let models = readGatewayModelsCache(cacheFile);
  if (models.length === 0) models = await fetchGatewayModels(token);
  const targets = models.filter((model) => (only === undefined || only.includes(model.id)) ).slice(0, limit);
  console.log(`probing ${targets.length} models, ${concurrency} at a time`);

  const options = { baseUrl: DEFAULT_GATEWAY_BASE_URL, headers: { authorization: `Bearer ${token}` } };
  const rows: Row[] = [];
  const started = Date.now();
  let next = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const at = next++;
      const model = targets[at];
      if (model === undefined) return;
      const probed = await probeModel(options, model.id);
      const row = { id: model.id, name: model.displayName ?? model.id, ...probed };
      rows.push(row);
      const c = row.capabilities;
      console.log(`[${rows.length}/${targets.length} +${Math.round((Date.now() - started) / 1000)}s] ${row.id.padEnd(22)} ${row.name.padEnd(34)} reasoning=${c.reasoning} tools=${c.tools} image=${c.image}`);
    }
  };
  await Promise.all(Array.from({ length: concurrency }, worker));
  rows.sort((a, b) => a.id.localeCompare(b.id));

  const out = resolve(flag("--out") ?? join(tokenFile, "..", "outsystems-gateway-capabilities.json"));
  mkdirSync(join(out, ".."), { recursive: true });
  writeFileSync(out, `${JSON.stringify({ probedAt: new Date().toISOString(), baseUrl: DEFAULT_GATEWAY_BASE_URL, models: rows }, null, 2)}\n`, "utf8");

  const count = (key: keyof ProbedCapabilities, verdict: string): number => rows.filter((row) => row.capabilities[key] === verdict).length;
  for (const key of ["reasoning", "tools", "image"] as const) {
    console.log(`${key}: supported=${count(key, ProbeVerdict.Supported)} ignored=${count(key, ProbeVerdict.Ignored)} rejected=${count(key, ProbeVerdict.Rejected)} unknown=${count(key, ProbeVerdict.Unknown)}`);
  }
  console.log(`wrote ${out}`);
  if (!argv.includes("--no-cache")) {
    const byId = new Map(rows.map((row) => [row.id, row.capabilities] as const));
    writeGatewayModelsCache(cacheFile, models.map((model) => ({ ...model, ...(byId.has(model.id) ? { capabilities: byId.get(model.id)! } : {}) })));
    console.log(`merged capabilities into ${cacheFile}`);
  }
}

main().catch((error) => {
  console.error(`probe failed: ${error instanceof Error ? error.message : String(error)}`);
  process.exit(1);
});
