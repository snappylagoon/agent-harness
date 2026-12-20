import { createClient } from "@agent-harness/client-sdk/index";
import type { AgentClient } from "@agent-harness/client-sdk/index";
import type { Page } from "playwright-core";

import { reload, waitFor } from "./support/Index";

export type AppClient = { readonly client: AgentClient; readonly baseUrl: string;  readonly token: string };

const SIDECAR_URL = /^https?:\/\/(127\.0\.0\.1|localhost):\d+\//;

export type SeenRequest = { readonly seq: number; readonly url: string; readonly authorization: string | undefined };

export function currentSidecar(requests: readonly SeenRequest[]): { baseUrl: string; token: string } | null {
  const last = requests
    .filter((one) => SIDECAR_URL.test(one.url) && /^Bearer .+/.test(one.authorization ?? ""))
    .sort((a, b) => b.seq - a.seq)[0];
  return last === undefined ? null : { baseUrl: new URL(last.url).origin, token: (last.authorization as string).replace(/^Bearer /, "") };
}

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
