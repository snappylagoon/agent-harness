import { defaultClient, chunkText, isAiCallError, aiMessageFromText, AiRole, roughTokenCounter } from "@agent-harness/core";

// Live embedding check through `client.embed`: vector sizes, dimensions, purposes, usage, over-long input, chunking, images.
// Usage: bun examples/LiveEmbeddings.ts <provider:model> [--dimensions N] [--purpose document|query] [--image <png>]
// Bedrock needs `aws sso login --profile apex-dev` and AWS_PROFILE=apex-dev; Ollama needs the server and the model pulled.
const address = process.argv[2] ?? "ollama:qwen3-embedding:latest";
const flag = (name: string): string | undefined => {
  const at = process.argv.indexOf(name);
  return at >= 0 ? process.argv[at + 1] : undefined;
};
const client = defaultClient();
const show = (label: string, value: unknown): void => console.log(`-- ${label}`, JSON.stringify(value));

const resolved = await client.resolve(address);
if (isAiCallError(resolved)) {
  show("resolve error", resolved);
  process.exit(1);
}
const caps = resolved.capabilities as unknown as { input?: { maxTokens?: number; modalities?: Set<string> }; output?: unknown };
show("resolve", { input: { maxTokens: caps.input?.maxTokens, modalities: [...(caps.input?.modalities ?? [])] }, defaults: resolved.defaults });

const vectorsOf = (result: unknown): number[][] => {
  const message = (result as { message: { content: { kind: string; vector?: number[]; values?: number[] }[] } }).message;
  return message.content.filter((part) => part.kind === "embedding").map((part) => (part.vector ?? part.values) as number[]);
};

async function embed(label: string, inputs: string | string[], options: Record<string, unknown> = {}): Promise<number[][]> {
  const started = performance.now();
  const result = await client.embed(address, inputs, options);
  const ms = Math.round(performance.now() - started);
  if (isAiCallError(result)) {
    show(label, { error: result.code, kind: result.kind, message: result.message.slice(0, 300), ms });
    return [];
  }
  const vectors = vectorsOf(result);
  show(label, { vectors: vectors.length, dims: vectors.map((vector) => vector.length), usage: result.usage, ms, norm0: Math.hypot(...(vectors[0] ?? [0])) });
  return vectors;
}

const dimensions = flag("--dimensions") ? Number(flag("--dimensions")) : undefined;
const base = dimensions ? { dimensions } : {};
await embed("one text", "The cat sat on the mat.", base);
await embed("batch of 3", ["alpha", "beta", "gamma"], base);
await embed("purpose=document", "A stored passage.", { ...base, purpose: "document" });
await embed("purpose=query", "a question", { ...base, purpose: "query" });
await embed("purpose=classification", "a label", { ...base, purpose: "classification" });
await embed("normalize=true", "norm me", { ...base, normalize: true });
await embed("normalize=false", "norm me", { ...base, normalize: false });
for (const size of [256, 512, 1024, 2048]) {
  await embed(`dimensions=${size}`, "dimension probe", { dimensions: size });
}
const png = flag("--image");
if (png) {
  const bytes = new Uint8Array(await Bun.file(png).arrayBuffer());
  const file = { kind: "file", mediaType: "image/png", source: { kind: "bytes", data: bytes } };
  const result = await client.embed(address, [file as never], base);
  show("image", isAiCallError(result) ? { error: result.code, kind: result.kind, message: result.message.slice(0, 200) } : { dims: vectorsOf(result).map((vector) => vector.length), usage: result.usage });
  const mixed = await client.embed(address, ["a red square", file as never], base);
  show("text+image", isAiCallError(mixed) ? { error: mixed.code, message: mixed.message.slice(0, 200) } : { dims: vectorsOf(mixed).map((vector) => vector.length), usage: mixed.usage });
} else {
  const fake = { kind: "file", mediaType: "image/png", source: { kind: "bytes", data: new Uint8Array([137, 80, 78, 71]) } };
  const result = await client.embed(address, [fake as never], base);
  show("image (4 bytes, media check)", isAiCallError(result) ? { error: result.code, kind: result.kind, message: result.message.slice(0, 200) } : { dims: vectorsOf(result).map((vector) => vector.length) });
}

// Over-long input: the real window against the model's own reported tokens.
const window = caps.input?.maxTokens ?? 8192;
const sentence = "The quarterly maintenance schedule for the east wing was moved because the contractor found corroded pipes. ";
const sizeFor = (target: number): string => {
  let text = "";
  let n = 0;
  while (roughTokenCounter([aiMessageFromText(AiRole.USER, text)]) < target) {
    text += `${sentence}(${n++}) `;
  }
  return text;
};
for (const factor of [0.5, 0.95, 1.1, 1.6]) {
  const text = sizeFor(Math.floor(window * factor));
  const estimate = roughTokenCounter([aiMessageFromText(AiRole.USER, text)]);
  const whole = await client.embed(address, text, base);
  show(`whole text ~${estimate} rough tokens (${factor} x window ${window})`, isAiCallError(whole) ? { error: whole.code, message: whole.message.slice(0, 200) } : { usage: whole.usage });
  const chunked = chunkText(text, { windowTokens: window });
  let worst = 0;
  let total = 0;
  const reals: number[] = [];
  for (const chunk of chunked.chunks) {
    const out = await client.embed(address, chunk.text, base);
    if (isAiCallError(out)) {
      show(`chunk ${chunk.index} error`, { code: out.code, message: out.message.slice(0, 200) });
      continue;
    }
    const real = out.usage.inputTokens ?? 0;
    reals.push(real);
    worst = Math.max(worst, real);
    total += real;
  }
  const overlap = chunked.chunks.slice(1).map((chunk, index) => chunked.chunks[index]!.end - chunk.start);
  show(`chunked ${factor}`, { chunks: chunked.chunks.length, budget: chunked.budgetTokens, realTokensPerChunk: reals, worstReal: worst, totalReal: total, overlapChars: overlap, hardSplits: chunked.hardSplits });
}

// Dense text the rough token counter undercounts: chunks cut to the rough budget must still fit the model's real window.
const dense: Record<string, string> = {
  cjk: "今日は天気がとても良いので、公園で友達と一緒にお弁当を食べました。".repeat(400),
  json: JSON.stringify(Array.from({ length: 400 }, (_, i) => ({ id: i, sku: `AB-${i * 7919}`, tags: ["x", "y"], price: i / 3 }))),
  code: "for (let i = 0; i < n; i++) { total += items[i].price * (1 + rate); if (total > limit) { break; } }\n".repeat(150),
  hex: Array.from({ length: 12000 }, (_, i) => ((i * 2654435761) >>> 0).toString(16)).join(""),
};
for (const [name, text] of Object.entries(dense)) {
  const chunked = chunkText(text, { windowTokens: window });
  const reals: (number | string)[] = [];
  for (const chunk of chunked.chunks.slice(0, 4)) {
    const out = await client.embed(address, chunk.text, base);
    reals.push(isAiCallError(out) ? `ERR ${out.code}` : out.usage.inputTokens);
  }
  show(`dense ${name}`, { chars: text.length, chunks: chunked.chunks.length, budget: chunked.budgetTokens, hardSplits: chunked.hardSplits, realFirst4: reals });
}
