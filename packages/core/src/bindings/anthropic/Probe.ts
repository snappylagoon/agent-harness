
export const ProbeVerdict = {
  Supported: "supported",
  Ignored: "ignored",
  Rejected: "rejected",
  Unknown: "unknown",
} as const;
export type ProbeVerdict = (typeof ProbeVerdict)[keyof typeof ProbeVerdict];

export type ProbedCapabilities = {
  readonly reasoning: ProbeVerdict;
  readonly tools: ProbeVerdict;
  readonly image: ProbeVerdict;
};

export type ProbeFetch = (url: string, init: { method: string; headers: Record<string, string>; body: string; signal?: AbortSignal }) => Promise<{ readonly status: number; json(): Promise<unknown>; text(): Promise<string> }>;

export type ProbeOptions = {
  readonly baseUrl: string;
  readonly headers: Readonly<Record<string, string>>;
  readonly fetch?: ProbeFetch;
  readonly timeoutMs?: number;
};

export type ProbeAnswer = { readonly status: number; readonly blocks: readonly string[]; readonly error: string | null };

const ONE_PIXEL_PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==";
const THINKING_BUDGET = 1024;
const ANTHROPIC_VERSION = "2023-06-01";

async function ask(options: ProbeOptions, body: Record<string, unknown>): Promise<ProbeAnswer> {
  const fetchFn = options.fetch ?? (globalThis.fetch as unknown as ProbeFetch);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), options.timeoutMs ?? 90_000);
  try {
    const response = await fetchFn(`${options.baseUrl.replace(/\/+$/, "")}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json", "anthropic-version": ANTHROPIC_VERSION, ...options.headers },
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await response.text();
    let parsed: unknown = null;
    try {
      parsed = JSON.parse(text);
    } catch {
      parsed = null;
    }
    if (response.status >= 200 && response.status < 300) {
      const content = (parsed as { content?: unknown } | null)?.content;
      const blocks = Array.isArray(content) ? content.map((block) => String((block as { type?: unknown }).type ?? "")) : [];
      return { status: response.status, blocks, error: null };
    }
    const message = (parsed as { error?: { message?: unknown } } | null)?.error?.message;
    return { status: response.status, blocks: [], error: (typeof message === "string" ? message : text).slice(0, 300) };
  } catch (error) {
    return { status: 0, blocks: [], error: error instanceof Error ? error.message : String(error) };
  } finally {
    clearTimeout(timer);
  }
}

const refused = (answer: ProbeAnswer): boolean => answer.status === 400 || answer.status === 422;

export function reasoningVerdict(answer: ProbeAnswer): ProbeVerdict {
  if (answer.status === 0 || answer.status >= 500 || answer.status === 401 || answer.status === 403 || answer.status === 429) return ProbeVerdict.Unknown;
  if (refused(answer)) return ProbeVerdict.Rejected;
  if (answer.status >= 200 && answer.status < 300) {
    return answer.blocks.includes("thinking") || answer.blocks.includes("redacted_thinking") ? ProbeVerdict.Supported : ProbeVerdict.Ignored;
  }
  return ProbeVerdict.Unknown;
}

export function featureVerdict(answer: ProbeAnswer): ProbeVerdict {
  if (answer.status >= 200 && answer.status < 300) return ProbeVerdict.Supported;
  if (refused(answer)) return ProbeVerdict.Rejected;
  return ProbeVerdict.Unknown;
}

export async function probeReasoning(options: ProbeOptions, model: string): Promise<{ verdict: ProbeVerdict; answer: ProbeAnswer }> {
  const answer = await ask(options, {
    model,
    max_tokens: THINKING_BUDGET * 2,
    thinking: { type: "enabled", budget_tokens: THINKING_BUDGET },
    messages: [{ role: "user", content: "What is 17 * 23? Think it through, then answer with the number only." }],
  });
  return { verdict: reasoningVerdict(answer), answer };
}

export async function probeTools(options: ProbeOptions, model: string): Promise<{ verdict: ProbeVerdict; answer: ProbeAnswer }> {
  const answer = await ask(options, {
    model,
    max_tokens: 256,
    tools: [{ name: "get_time", description: "Returns the current time.", input_schema: { type: "object", properties: {}, required: [] } }],
    tool_choice: { type: "auto" },
    messages: [{ role: "user", content: "What time is it? Use the tool." }],
  });
  return { verdict: featureVerdict(answer), answer };
}

export async function probeImage(options: ProbeOptions, model: string): Promise<{ verdict: ProbeVerdict; answer: ProbeAnswer }> {
  const answer = await ask(options, {
    model,
    max_tokens: 64,
    messages: [
      {
        role: "user",
        content: [
          { type: "image", source: { type: "base64", media_type: "image/png", data: ONE_PIXEL_PNG } },
          { type: "text", text: "Reply with the word ok." },
        ],
      },
    ],
  });
  return { verdict: featureVerdict(answer), answer };
}

export async function probeModel(options: ProbeOptions, model: string): Promise<{ capabilities: ProbedCapabilities; errors: Record<string, string> }> {
  const [reasoning, tools, image] = [await probeReasoning(options, model), await probeTools(options, model), await probeImage(options, model)];
  const errors: Record<string, string> = {};
  for (const [name, result] of [["reasoning", reasoning], ["tools", tools], ["image", image]] as const) {
    if (result.answer.error !== null) errors[name] = `${result.answer.status}: ${result.answer.error}`;
  }
  return { capabilities: { reasoning: reasoning.verdict, tools: tools.verdict, image: image.verdict }, errors };
}
