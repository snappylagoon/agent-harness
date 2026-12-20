import type { FetchFunction } from "@agent-harness/core/bindings/http/HttpBinding";


export type MediaSent = { readonly url: string; readonly method: string; readonly headers: Record<string, string>; readonly body: string; readonly form: FormData | undefined };

export type MediaAnswer = { readonly status?: number; readonly json?: unknown; readonly bytes?: Uint8Array; readonly contentType?: string };

export function mediaFetch(...script: MediaAnswer[]): { readonly fetch: FetchFunction; readonly sent: MediaSent[] } {
  const sent: MediaSent[] = [];
  const fetch: FetchFunction = async (input, init) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key] = value;
    });
    const body = init?.body;
    sent.push({ url: input, method: init?.method ?? "GET", headers, body: typeof body === "string" ? body : "", form: body instanceof FormData ? body : undefined });
    const answer = script[Math.min(sent.length - 1, script.length - 1)] as MediaAnswer;
    return new Response((answer.bytes === undefined ? undefined : new Uint8Array(answer.bytes)) ?? JSON.stringify(answer.json ?? {}), { status: answer.status ?? 200, headers: answer.contentType === undefined ? {} : { "content-type": answer.contentType } });
  };
  return { fetch, sent };
}

export async function mediaFixture(name: string): Promise<unknown> {
  return Bun.file(new URL(`../fixtures/openrouter/media/${name}.json`, import.meta.url)).json();
}
