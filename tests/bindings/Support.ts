import type { ChatRoute, ChatStreamItem } from "@agent-harness/core/Execution";
import type { FetchFunction } from "@agent-harness/core/bindings/http/HttpBinding";
import type { ChatRequest } from "@agent-harness/core/converters/Converter";
import { isAiCallError } from "@agent-harness/core/generation/Result";
import type { AiCallError } from "@agent-harness/core/Errors";
import { AiProviderSchema } from "@agent-harness/core/models/Catalogue";
import type { AiProvider } from "@agent-harness/core/models/Catalogue";

// What the binding tests share: a fake `fetch` that records each request and answers from a script (never a network, never a
// real key), the SSE body builders, and a route and request to send.

export type Sent = { readonly url: string; readonly method: string; readonly headers: Record<string, string>; readonly body: string; readonly signal: AbortSignal | undefined };

export type Answer = { readonly status?: number; readonly json?: unknown; readonly text?: string };

/** A fetch that answers each call from `script` in order (the last answer repeats) and records what was sent. */
export function fakeFetch(...script: Answer[]): { readonly fetch: FetchFunction; readonly sent: Sent[] } {
  const sent: Sent[] = [];
  const fetch: FetchFunction = async (input, init) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key] = value;
    });
    sent.push({ url: input, method: init?.method ?? "GET", headers, body: typeof init?.body === "string" ? init.body : "", signal: init?.signal ?? undefined });
    const answer = script[Math.min(sent.length - 1, script.length - 1)] as Answer;
    return new Response(answer.text ?? JSON.stringify(answer.json ?? {}), { status: answer.status ?? 200 });
  };
  return { fetch, sent };
}

/** A fetch whose body is the SSE `text`, delivered a few bytes at a time (a chunk may end inside a line). */
export function sseFetch(text: string): { readonly fetch: FetchFunction; readonly sent: Sent[] } {
  const sent: Sent[] = [];
  const fetch: FetchFunction = async (input, init) => {
    sent.push({ url: input, method: init?.method ?? "GET", headers: {}, body: typeof init?.body === "string" ? init.body : "", signal: init?.signal ?? undefined });
    const bytes = new TextEncoder().encode(text);
    return new Response(
      new ReadableStream({
        start(controller) {
          for (let at = 0; at < bytes.length; at += 7) {
            controller.enqueue(bytes.slice(at, at + 7));
          }
          controller.close();
        },
      }),
      { status: 200 },
    );
  };
  return { fetch, sent };
}

/** A fetch whose stream sends `first`, then stays open until the request is aborted. */
export function hangingFetch(first: string): { readonly fetch: FetchFunction; readonly sent: Sent[] } {
  const sent: Sent[] = [];
  const fetch: FetchFunction = async (input, init) => {
    sent.push({ url: input, method: init?.method ?? "GET", headers: {}, body: typeof init?.body === "string" ? init.body : "", signal: init?.signal ?? undefined });
    if (init?.signal?.aborted) {
      throw new DOMException("aborted", "AbortError");
    }
    return new Response(
      new ReadableStream({
        start(controller) {
          controller.enqueue(new TextEncoder().encode(first));
          init?.signal?.addEventListener("abort", () => controller.error(new DOMException("aborted", "AbortError")), { once: true });
        },
      }),
      { status: 200 },
    );
  };
  return { fetch, sent };
}

/** `data:` lines (and an `event:` line when given), each event ended by a blank line. */
export function sse(...events: (unknown | { readonly event: string; readonly data: unknown })[]): string {
  return events
    .map((one) => {
      const named = typeof one === "object" && one !== null && "event" in one && "data" in one ? (one as { event: string; data: unknown }) : undefined;
      const data = typeof (named?.data ?? one) === "string" ? String(named?.data ?? one) : JSON.stringify(named?.data ?? one);
      return `${named === undefined ? "" : `event: ${named.event}\n`}data: ${data}\n\n`;
    })
    .join("");
}

export function providerOf(protocol: string, extra: Partial<{ credentialRef: string; connection: Record<string, unknown> }> = {}): AiProvider {
  return AiProviderSchema.parse({ id: "p", protocol, ...extra });
}

export function routeOf(provider: AiProvider, modelId: string): ChatRoute {
  return { model: { provider: provider.protocol, id: modelId }, provider, resolved: {} as never, requireParameters: false };
}

export const REQUEST: ChatRequest = { model: "ignored", messages: [{ role: "user", content: "Say hi" }], max_tokens: 64 } as ChatRequest;

export async function collect(items: AsyncIterable<ChatStreamItem>): Promise<ChatStreamItem[]> {
  const out: ChatStreamItem[] = [];
  for await (const item of items) {
    out.push(item);
  }
  return out;
}

/** The text of every chunk, and the error that ended the stream, if one did. */
export function textOf(items: readonly ChatStreamItem[]): { readonly text: string; readonly error: AiCallError | undefined; readonly finish: string | null } {
  let text = "";
  let finish: string | null = null;
  let error: AiCallError | undefined;
  for (const item of items) {
    if (isAiCallError(item)) {
      error = item;
      continue;
    }
    for (const choice of item.chunk.choices) {
      text += choice.delta.content ?? "";
      finish = choice.finish_reason ?? finish;
    }
  }
  return { text, error, finish };
}
