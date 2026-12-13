import { deflateSync } from "node:zlib";

import { BedrockRuntimeClient, InvokeModelCommand } from "../packages/core/node_modules/@aws-sdk/client-bedrock-runtime";
import { defaultClient, chunkText, embeddingInputsOf, isAiCallError } from "@agent-harness/core";

// Live Bedrock embedding probes through `client.embed`: real input limits, dimensions, images, batches, purposes.
// Usage: AWS_PROFILE=root-dev bun examples/LiveBedrockEmbeddings.ts [titan2|titanmm|cohere3|cohere4|all]
// Needs `aws sso login --profile root-dev`. Spends a few hundred small calls (cents).
const which = process.argv[2] ?? "all";
const client = defaultClient();
const show = (label: string, value: unknown): void => console.log(`-- ${label}`, JSON.stringify(value));
let calls = 0;
let tokens = 0;

type Probe = { ok: boolean; message?: string; usage?: number; dims?: number[]; ms: number };

async function probe(address: string, inputs: string | readonly unknown[], options: Record<string, unknown> = {}): Promise<Probe> {
  const started = performance.now();
  calls += 1;
  const result = await client.embed(address, inputs as never, options);
  const ms = Math.round(performance.now() - started);
  if (isAiCallError(result)) {
    return { ok: false, message: `${result.code}: ${result.message}`.slice(0, 260), ms };
  }
  const parts = result.message.content.filter((part) => part.kind === "embedding") as unknown as { vector?: number[]; values?: number[] }[];
  tokens += result.usage.inputTokens ?? 0;
  return { ok: true, usage: result.usage.inputTokens ?? 0, dims: parts.map((part) => (part.vector ?? part.values ?? []).length), ms };
}

// The largest n in [lo, hi) for which the probe is ok (lo must be ok, hi refused); the first refusal's message is kept.
async function bisect(lo: number, hi: number, run: (n: number) => Promise<Probe>): Promise<{ largestOk: number; firstRefused: number; message?: string; usageAtOk?: number }> {
  let message: string | undefined;
  let usageAtOk: number | undefined;
  while (hi - lo > 1) {
    const mid = Math.floor((lo + hi) / 2);
    const out = await run(mid);
    if (out.ok) {
      lo = mid;
      usageAtOk = out.usage;
    } else {
      hi = mid;
      message = out.message;
    }
  }
  return { largestOk: lo, firstRefused: hi, message, usageAtOk };
}

// A PNG of w x h: `noise` makes it incompressible (a big file), otherwise a smooth gradient (a small one).
function png(width: number, height: number, noise: boolean): Uint8Array {
  const crcTable = Array.from({ length: 256 }, (_, n) => {
    let c = n;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    return c >>> 0;
  });
  const crc = (buf: Uint8Array): number => {
    let c = 0xffffffff;
    for (const byte of buf) c = crcTable[(c ^ byte) & 0xff]! ^ (c >>> 8);
    return (c ^ 0xffffffff) >>> 0;
  };
  const chunk = (type: string, data: Uint8Array): Uint8Array => {
    const out = new Uint8Array(12 + data.length);
    const view = new DataView(out.buffer);
    view.setUint32(0, data.length);
    out.set(new TextEncoder().encode(type), 4);
    out.set(data, 8);
    view.setUint32(8 + data.length, crc(out.subarray(4, 8 + data.length)));
    return out;
  };
  const header = new Uint8Array(13);
  const hv = new DataView(header.buffer);
  hv.setUint32(0, width);
  hv.setUint32(4, height);
  header.set([8, 2, 0, 0, 0], 8);
  const raw = new Uint8Array(height * (1 + width * 3));
  let seed = 12345;
  for (let y = 0; y < height; y++) {
    const row = y * (1 + width * 3);
    for (let x = 0; x < width; x++) {
      seed = (seed * 1103515245 + 12345) >>> 0;
      raw[row + 1 + x * 3] = noise ? seed >>> 24 : Math.floor((x / width) * 255);
      raw[row + 2 + x * 3] = noise ? (seed >>> 16) & 255 : Math.floor((y / height) * 255);
      raw[row + 3 + x * 3] = noise ? (seed >>> 8) & 255 : 128;
    }
  }
  const parts = [new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]), chunk("IHDR", header), chunk("IDAT", new Uint8Array(deflateSync(raw))), chunk("IEND", new Uint8Array(0))];
  const out = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    out.set(part, at);
    at += part.length;
  }
  return out;
}
const imagePart = (bytes: Uint8Array): unknown => ({ kind: "file", mediaType: "image/png", source: { kind: "bytes", data: bytes } });

// Dense and ordinary texts, to see if chunkText's chunks (window x 0.8 in rough tokens) fit the model's real limit.
const samples = (): Record<string, string> => ({
  prose: "The quarterly maintenance schedule for the east wing was moved because the contractor found corroded pipes. ".repeat(900),
  json: JSON.stringify(Array.from({ length: 1500 }, (_, i) => ({ id: i, sku: `AB-${i * 7919}`, tags: ["x", "y"], price: i / 3 }))),
  code: "for (let i = 0; i < n; i++) { total += items[i].price * (1 + rate); if (total > limit) { break; } }\n".repeat(600),
  cjk: "今日は天気がとても良いので、公園で友達と一緒にお弁当を食べました。".repeat(1200),
  hex: Array.from({ length: 40000 }, (_, i) => ((i * 2654435761) >>> 0).toString(16)).join(""),
});

async function chunkCheck(address: string, window: number, extra: Record<string, unknown> = {}): Promise<void> {
  for (const [name, text] of Object.entries(samples())) {
    const chunked = chunkText(text, { windowTokens: window });
    const reals: (number | string)[] = [];
    for (const piece of chunked.chunks.slice(0, 14)) {
      const out = await probe(address, piece.text, extra);
      reals.push(out.ok ? (out.usage as number) : `ERR(${piece.text.length} chars) ${out.message?.slice(0, 110)}`);
    }
    show(`chunkText ${name}`, { chars: text.length, chunks: chunked.chunks.length, checkedFirst: reals.length, budgetRough: chunked.budgetTokens, hardSplits: chunked.hardSplits, realTokens: reals });
  }
}

// Is a long text refused, cut, or embedded whole? Two texts that share their first K words and differ after: equal vectors mean the tail is ignored.
async function truncation(address: string, options: Record<string, unknown>): Promise<void> {
  const vector = async (text: string): Promise<number[]> => {
    calls += 1;
    const result = await client.embed(address, text, options);
    if (isAiCallError(result)) {
      return [];
    }
    const part = result.message.content.find((item) => item.kind === "embedding") as unknown as { vector?: number[]; values?: number[] };
    return part.vector ?? part.values ?? [];
  };
  const cosine = (a: number[], b: number[]): number => a.reduce((sum, x, i) => sum + x * (b[i] ?? 0), 0) / (Math.hypot(...a) * Math.hypot(...b));
  const head = Array.from({ length: 40 }, (_, i) => `alpha${i}`).join(" ");
  for (const shared of [40, 90, 140, 400, 1500]) {
    const filler = Array.from({ length: shared - 40 }, (_, i) => `beta${i}`).join(" ");
    const a = await vector(`${head} ${filler} red apples green pears`);
    const b = await vector(`${head} ${filler} blue ocean waves harbour`);
    show(`truncation: ${shared} shared words then different tails`, { cosine: a.length > 0 && b.length > 0 ? Number(cosine(a, b).toFixed(6)) : "error" });
  }
}

async function titan2(): Promise<void> {
  const address = "bedrock-eu:amazon.titan-embed-text-v2:0";
  const resolved = await client.resolve(address);
  if (isAiCallError(resolved)) {
    show("titan2 resolve", resolved);
    return;
  }
  const window = resolved.capabilities.input.maxTokens ?? 8192;
  show("titan2 caps", { window });
  // "a " is about one token per two characters: isolates the token limit from the character limit.
  show("titan2 token limit (text 'a a a ...')", await bisect(2000, 30000, (n) => probe(address, "a ".repeat(n), { dimensions: 256 })));
  const words = (n: number): string => Array.from({ length: n }, (_, i) => `w${i % 997}`).join(" ");
  const byWords = await bisect(1000, 12000, (n) => probe(address, words(n), { dimensions: 256 }));
  show("titan2 words w0..w996 (tokens per word differ)", { ...byWords, charsAtOk: words(byWords.largestOk).length });
  show("titan2 50,000 and 50,001 characters of 'x'", { at50000: await probe(address, "x".repeat(50000), { dimensions: 256 }), at50001: await probe(address, "x".repeat(50001), { dimensions: 256 }) });
  await chunkCheck(address, window, { dimensions: 256 });
  for (const dimensions of [256, 512, 1024]) {
    show(`titan2 dimensions=${dimensions} (normalize default, then false)`, [await probe(address, "dimension probe", { dimensions }), await probe(address, "dimension probe", { dimensions, normalize: false })]);
  }
  show("titan2 batch of 8 (client sends 1 per call)", await probe(address, Array.from({ length: 8 }, (_, i) => `short sentence number ${i}`)));
  show("titan2 empty string", await probe(address, ""));
}

async function titanmm(): Promise<void> {
  const address = "bedrock-eu:amazon.titan-embed-image-v1";
  const resolved = await client.resolve(address);
  if (isAiCallError(resolved)) {
    show("titanmm resolve", resolved);
    return;
  }
  show("titanmm caps input", resolved.capabilities.input);
  show("text", await probe(address, "a red square on a white background", { dimensions: 256 }));
  for (const size of [8, 64, 256, 1024]) {
    const bytes = png(size, size, false);
    show(`image ${size}x${size} gradient (${bytes.length} bytes)`, await probe(address, [imagePart(bytes)], { dimensions: 256 }));
  }
  for (const dimensions of [256, 384, 1024]) {
    show(`image 256x256 dimensions=${dimensions}`, await probe(address, [imagePart(png(256, 256, false))], { dimensions }));
    show(`text dimensions=${dimensions}`, await probe(address, "a red square", { dimensions }));
  }
  show("dimensions=512 (not offered)", await probe(address, "a red square", { dimensions: 512 }));
  show("mixed [text, image] in one call", await probe(address, ["a red square", imagePart(png(64, 64, false))], { dimensions: 256 }));
  show("text limit ('a ' x n)", await bisect(60, 700, (n) => probe(address, "a ".repeat(n), { dimensions: 256 })));
  show("text limit (words w0 w1 ...)", await bisect(30, 600, (n) => probe(address, Array.from({ length: n }, (_, i) => `w${i}`).join(" "), { dimensions: 256 })));
  for (const width of [1024, 1600, 2048, 3000]) {
    const bytes = png(width, width, true);
    show(`image ${width}x${width} noise (${(bytes.length / 1e6).toFixed(2)} MB)`, await probe(address, [imagePart(bytes)], { dimensions: 256 }));
  }
  show("image 4000x30 (extreme aspect)", await probe(address, [imagePart(png(4000, 30, false))], { dimensions: 256 }));
  // Does our gate agree with reality? What embeddingInputsOf lets through for these capabilities.
  const message = { role: "user", content: [{ kind: "text", text: "a ".repeat(500) }, imagePart(png(3000, 3000, true)), imagePart(png(8, 8, false))] };
  const gate = embeddingInputsOf(message as never, resolved.capabilities);
  show("gate: embeddingInputsOf for a text of ~500 tokens, a 3000x3000 noise PNG and an 8x8 PNG", { inputs: gate.inputs.map((input) => ({ medium: input.medium, chunk: `${input.chunkIndex + 1}/${input.chunkCount}`, size: typeof input.input === "string" ? input.input.length : "file" })), skipped: gate.skipped });
  await truncation(address, { dimensions: 256 });
  await chunkCheck(address, resolved.capabilities.input.maxTokens ?? 128, { dimensions: 256 });
}

async function cohere(address: string, family: "v3" | "v4"): Promise<void> {
  const resolved = await client.resolve(address);
  if (isAiCallError(resolved)) {
    show(`${address} resolve`, resolved);
    return;
  }
  show(`${address} caps input`, resolved.capabilities.input);
  show("one text", await probe(address, "The cat sat on the mat."));
  for (const purpose of ["document", "query", "classification", "clustering"]) {
    show(`purpose=${purpose}`, await probe(address, "A stored passage.", { purpose }));
  }
  const sentences = Array.from({ length: 97 }, (_, i) => `Short sentence number ${i} about gardening.`);
  show("batch 96 (one call)", await probe(address, sentences.slice(0, 96)));
  show("batch 97 (client splits into 96 + 1)", await probe(address, sentences));
  show("batch 200 (client splits)", await probe(address, Array.from({ length: 200 }, (_, i) => `Item ${i}`)));
  for (const dimensions of family === "v4" ? [256, 512, 1024, 1536, 2048] : [256, 1024]) {
    show(`dimensions=${dimensions}`, await probe(address, "dimension probe", { dimensions }));
  }
  show("normalize=false", await probe(address, "x", { normalize: false }));
  show("input token limit with truncate NONE ('a a a ...')", await bisect(100, family === "v4" ? 60000 : 1500, (n) => probe(address, "a ".repeat(n))));
  const prose = "Quarterly figures were restated after the audit found two misclassified accounts. ".repeat(family === "v4" ? 400 : 60);
  show("prose near the window", await probe(address, prose));
  await chunkCheck(address, resolved.capabilities.input.maxTokens ?? 512);
  if (family === "v4") {
    // What an image input would take: the same InvokeModel with `images` (data URIs) and input_type image; our binding sends `texts` only.
    const raw = new BedrockRuntimeClient({ region: "eu-west-1" });
    const body = { input_type: "image", embedding_types: ["float"], images: [`data:image/png;base64,${Buffer.from(png(64, 64, false)).toString("base64")}`], output_dimension: 256 };
    for (const id of ["cohere.embed-v4:0", "eu.cohere.embed-v4:0"]) {
      try {
        calls += 1;
        const out = await raw.send(new InvokeModelCommand({ modelId: id, contentType: "application/json", accept: "*/*", body: JSON.stringify(body) }));
        const parsed = JSON.parse(new TextDecoder().decode(out.body)) as { embeddings?: { float?: number[][] }; response_type?: string };
        show(`RAW InvokeModel ${id} with an image`, { response_type: parsed.response_type, dims: parsed.embeddings?.float?.map((vector) => vector.length), status: out.$metadata.httpStatusCode });
        break;
      } catch (error) {
        show(`RAW InvokeModel ${id} with an image`, { error: String((error as Error).message).slice(0, 220) });
      }
    }
  }
}

if (which === "trunc") {
  await truncation("bedrock-eu:amazon.titan-embed-image-v1", { dimensions: 256 });
  await truncation("bedrock-eu:amazon.titan-embed-text-v2:0", { dimensions: 256 });
}
if (which === "all" || which === "titan2") await titan2();
if (which === "all" || which === "titanmm") await titanmm();
if (which === "all" || which === "cohere3") {
  // english-v3 is not described by the client (unknown_model without a catalogue row): only the raw batch probe below uses it
  await cohere("bedrock-eu:cohere.embed-multilingual-v3", "v3");
}
if (which === "all" || which === "cohere4") await cohere("bedrock-eu:cohere.embed-v4:0", "v4");
show("TOTAL", { embedCallsMadeByThisScript: calls, inputTokensReported: tokens });

// The real per-call batch limit of Cohere, raw, against what the client lets through (the catalogue says 64).
if (which === "cohere-batch") {
  const raw = new BedrockRuntimeClient({ region: "eu-west-1" });
  for (const id of ["cohere.embed-multilingual-v3", "cohere.embed-english-v3", "eu.cohere.embed-v4:0"]) {
    for (const count of [64, 96, 97]) {
      const body = { texts: Array.from({ length: count }, (_, i) => `Short sentence number ${i}.`), input_type: "search_document", embedding_types: ["float"], truncate: "NONE" };
      try {
        calls += 1;
        const out = await raw.send(new InvokeModelCommand({ modelId: id, contentType: "application/json", accept: "*/*", body: JSON.stringify(body) }));
        const parsed = JSON.parse(new TextDecoder().decode(out.body)) as { embeddings?: { float?: number[][] } };
        show(`RAW ${id} batch ${count}`, { vectors: parsed.embeddings?.float?.length, tokensHeader: out.$metadata.httpStatusCode });
      } catch (error) {
        show(`RAW ${id} batch ${count}`, { error: String((error as Error).message).slice(0, 200) });
      }
    }
  }
  show("client batch of 64 on multilingual-v3", await probe("bedrock-eu:cohere.embed-multilingual-v3", Array.from({ length: 64 }, (_, i) => `Short sentence number ${i}.`)));
  show("client batch of 64 on v4", await probe("bedrock-eu:cohere.embed-v4:0", Array.from({ length: 64 }, (_, i) => `Short sentence number ${i}.`)));
}
