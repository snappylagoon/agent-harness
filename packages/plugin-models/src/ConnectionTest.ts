import {
  BEDROCK_CONVERSE,
  OLLAMA,
  bedrockRuntimeClient,
  ModelCatalogueErrorCode,
  providerModelAddress,
  type AiProvider,
  type AiProviderModel,
} from "@agent-harness/core";

import { CatalogueError } from "./CatalogueEdit";
import type { ModelsFiles } from "./ModelsFiles";

/**
 * The connection test of a provider or a link (docs/specs/MODELS_EDITING_PLAN.md, "Test button"): is the endpoint reachable, do the credentials resolve, is the
 * model installed. It never calls a model: `generate`, `converse` and `embed` are never reached, so it spends no tokens. The network and the credential chain
 * are injected, so a test uses fakes (never a real AWS profile or the network).
 */

export type ConnectionCheck = { readonly name: string; readonly ok: boolean; readonly detail: string };
export type ConnectionTestResult = { readonly ok: boolean; readonly latency_ms: number; readonly checks: readonly ConnectionCheck[] };

export type ConnectionDeps = {
  /** The HTTP client. Default: the global `fetch`. */
  readonly fetch?: typeof fetch;
  /** Resolves the AWS credential chain for a region and profile (throws when it does not). Default: the SDK client's own chain. Never returns the secret to the caller. */
  readonly credentials?: (input: { readonly region: string; readonly profile: string | null }) => Promise<void>;
  /** Milliseconds each request may take. Default 10000. */
  readonly timeoutMs?: number;
};

const message = (error: unknown): string => (error instanceof Error ? error.message : String(error));

async function defaultCredentials({ region, profile }: { readonly region: string; readonly profile: string | null }): Promise<void> {
  const resolver = bedrockRuntimeClient(region, { profile }).config.credentials;
  await resolver();
}

type Run = { readonly fetch: typeof fetch; readonly timeoutMs: number };

/** One request whose answer is judged by `judge(status)`; a thrown error is a failed check. */
async function request(run: Run, name: string, url: string, init: RequestInit, judge: (status: number) => { ok: boolean; detail: string }): Promise<ConnectionCheck> {
  try {
    const response = await run.fetch(url, { ...init, signal: AbortSignal.timeout(run.timeoutMs) });
    await response.body?.cancel();
    return { name, ...judge(response.status) };
  } catch (error) {
    return { name, ok: false, detail: message(error) };
  }
}

const baseOf = (provider: AiProvider, fallback: string): string => String(provider.connection["base_url"] || fallback).replace(/\/+$/, "");

async function ollamaChecks(run: Run, provider: AiProvider, link: AiProviderModel | undefined): Promise<ConnectionCheck[]> {
  const base = baseOf(provider, "http://localhost:11434");
  const reachable = await request(run, "reachable", `${base}/api/tags`, { method: "GET" }, (status) => ({ ok: status === 200, detail: `GET ${base}/api/tags answered ${status}` }));
  if (link === undefined || !reachable.ok) {
    return [reachable];
  }
  const installed = await request(
    run,
    "installed",
    `${base}/api/show`,
    { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: link.id }) },
    (status) => ({ ok: status === 200, detail: status === 200 ? `${link.id} is installed` : status === 404 ? `${link.id} is not installed (ollama pull it)` : `POST /api/show answered ${status}` }),
  );
  return [reachable, installed];
}

async function bedrockChecks(run: Run, deps: ConnectionDeps, provider: AiProvider, link: AiProviderModel | undefined): Promise<ConnectionCheck[]> {
  const region = String(provider.connection["region"] || "");
  const profile = provider.connection["profile"] ? String(provider.connection["profile"]) : null;
  if (region === "") {
    return [{ name: "region", ok: false, detail: "the provider has no connection.region" }];
  }
  const checks: ConnectionCheck[] = [];
  try {
    await (deps.credentials ?? defaultCredentials)({ region, profile });
    checks.push({ name: "credentials", ok: true, detail: `credentials ok for ${profile === null ? "the default chain" : `profile ${profile}`} in ${region}` });
  } catch (error) {
    checks.push({ name: "credentials", ok: false, detail: message(error) });
  }
  const endpoint = `https://bedrock-runtime.${region}.amazonaws.com/`;
  // any answer, even a refusal of an unsigned request, shows the region's runtime endpoint is there
  checks.push(await request(run, "endpoint", endpoint, { method: "GET" }, (status) => ({ ok: true, detail: `${endpoint} answered ${status}` })));
  if (link !== undefined) {
    checks.push({ name: "listing", ok: true, detail: `${link.id}: not checked (the build has no control-plane access, so no listing is asked); credentials ok, listing not permitted` });
  }
  return checks;
}

async function otherChecks(run: Run, provider: AiProvider): Promise<ConnectionCheck[]> {
  const base = provider.connection["base_url"];
  if (typeof base !== "string" || base === "") {
    return [{ name: "protocol", ok: false, detail: `no connection test for protocol '${provider.protocol}' without a base_url` }];
  }
  return [await request(run, "reachable", base, { method: "GET" }, (status) => ({ ok: true, detail: `${base} answered ${status}` }))];
}

/**
 * Test `target.provider` (a provider id) or `target.link` (an address `<provider>:<wire id>`) of the current catalogue. Ollama: `GET /api/tags`, and for a link
 * `POST /api/show`. Bedrock: the credential chain and the region's runtime endpoint. Throws `model_invalid` for neither or both, or an unknown id.
 */
export async function testConnection(files: ModelsFiles, target: { readonly provider?: string | undefined; readonly link?: string | undefined }, deps: ConnectionDeps = {}): Promise<ConnectionTestResult> {
  if (files.userPath === null) {
    throw new CatalogueError(ModelCatalogueErrorCode.NotConfigured, "this host keeps no user layer of the model catalogue (no models.user.yaml is configured)");
  }
  if ((target.provider === undefined) === (target.link === undefined)) {
    throw new CatalogueError(ModelCatalogueErrorCode.Invalid, "give a provider or a link to test, not both and not neither");
  }
  const current = files.current();
  const link = target.link === undefined ? undefined : current.providerModels.find((candidate) => providerModelAddress(candidate) === target.link);
  if (target.link !== undefined && link === undefined) {
    throw new CatalogueError(ModelCatalogueErrorCode.Invalid, `link '${target.link}' is not in the catalogue`);
  }
  const providerId = link?.providerId ?? target.provider;
  const provider = current.providers.find((candidate) => candidate.id === providerId);
  if (provider === undefined) {
    throw new CatalogueError(ModelCatalogueErrorCode.Invalid, `provider '${providerId}' is not in the catalogue`);
  }
  const run: Run = { fetch: deps.fetch ?? fetch, timeoutMs: deps.timeoutMs ?? 10_000 };
  const started = Date.now();
  const checks =
    provider.protocol === OLLAMA
      ? await ollamaChecks(run, provider, link)
      : provider.protocol === BEDROCK_CONVERSE
        ? await bedrockChecks(run, deps, provider, link)
        : await otherChecks(run, provider);
  return { ok: checks.every((check) => check.ok), latency_ms: Date.now() - started, checks };
}
