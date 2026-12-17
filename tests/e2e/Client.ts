// A client of the running app's own sidecar for the WebView2 specs: the page keeps the sidecar's address and token to itself, so they are read from the
// last authorised request the page makes after a reload. The specs use it to make sessions (a model, a project, an agent), to read results the agent cannot be
// trusted about (`ui.plugins.list`, the tool calls of the session records) and for the deterministic refusals.
import { createClient } from "@agent-harness/client-sdk/index";
import type { AgentClient } from "@agent-harness/client-sdk/index";
import type { Page } from "playwright-core";

import { reload, waitFor } from "./support/Index";

export type AppClient = { readonly client: AgentClient; readonly baseUrl: string; /** The bearer token of the page, for a spec that calls a route the SDK has no method for (plugin data). */ readonly token: string };

const SIDECAR_URL = /^https?:\/\/(127\.0\.0\.1|localhost):\d+\//;

export type SeenRequest = { readonly seq: number; readonly url: string; readonly authorization: string | undefined };

/**
 * The sidecar the page talks to now: the address and token of the LAST authorised call to a local address. Every page load starts its own sidecar, so the
 * calls made before a reload come from the old page and its sidecar, which a client must not use: it would not see what the new one holds in memory (the
 * folders given to the file tools, for one).
 */
export function currentSidecar(requests: readonly SeenRequest[]): { baseUrl: string; token: string } | null {
  const last = requests
    .filter((one) => SIDECAR_URL.test(one.url) && /^Bearer .+/.test(one.authorization ?? ""))
    .sort((a, b) => b.seq - a.seq)[0];
  return last === undefined ? null : { baseUrl: new URL(last.url).origin, token: (last.authorization as string).replace(/^Bearer /, "") };
}

/** Reload the page and read the address and bearer token of the sidecar of the reloaded page (its last authorised call). */
export async function connectClient(page: Page): Promise<AppClient> {
  const requests: SeenRequest[] = [];
  let seq = 0;
  const onRequest = (request: { url(): string; allHeaders(): Promise<Record<string, string>> }): void => {
    const mine = seq++;
    void request.allHeaders().then((headers) => requests.push({ seq: mine, url: request.url(), authorization: headers["authorization"] }));
  };
  page.on("request", onRequest);
  try {
    await reload(page);
    const seen = await waitFor(() => currentSidecar(requests), 30_000, "an authorised request of the page to its sidecar (address and token)");
    return { client: createClient({ baseUrl: seen.baseUrl, token: seen.token }), baseUrl: seen.baseUrl, token: seen.token };
  } finally {
    page.off("request", onRequest);
  }
}
