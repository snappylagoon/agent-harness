import { existsSync, mkdirSync, statSync, writeFileSync } from "node:fs";
import { extname, join } from "node:path";

import { AgentError, CLIENT_ERROR_CODES, TERMINAL_JOB_STATUSES } from "@agent-harness/client-sdk";
import type { AiBytes, AiCallOptions, AiClient, AiJob, AiResponse, AiStream } from "@agent-harness/client-sdk";

import { UsageError } from "../Args";
import { flag } from "../Command";
import type { Command, Context } from "../Command";
import { EXIT } from "../Exit";
import { bytesLabel, inline, orNone, renderTable } from "../Format";
import { IN_FLAG, OUT_FLAG, readInput, readInputBytes, readJsonInput, writeOutput } from "../Input";

// The model API (`/api/v1/ai`): OpenRouter-shaped calls over the SDK's AiClient. These commands need a server.
// Request bodies are built here as plain objects: the server validates them against the OpenRouter schemas, so a cast marks the one
// place where this file hands a loose object to a typed SDK method.

type Json = Record<string, unknown>;
type ModelRow = { readonly id: string; readonly name?: string; readonly context_length?: number | null };

const MODEL_FLAG = flag("model", "string", "The model id", { value: "<id>" });
const STREAM_FLAG = flag("stream", "boolean", "Stream the answer (default on; --stream=false waits for the whole answer). With --json it streams only when given: one JSON line per chunk");

// ---------------------------------------------------------------- shared helpers

/** The options every SDK call takes: Ctrl-C aborts it. */
const callOptions = (ctx: Context): AiCallOptions => (ctx.io.signal === undefined ? {} : { signal: ctx.io.signal });

const asBody = (value: unknown): never => value as never;

/** The text a command works on: the positional words, else `--in <file|->`, else piped standard input. `words` tells which. */
async function givenText(ctx: Context, what: string): Promise<{ readonly text: string; readonly words: boolean }> {
  const source = ctx.flags.string("in");
  if (ctx.args.length > 0) {
    if (source !== undefined) {
      throw new UsageError(`give the ${what} as words or with --in, not both`);
    }
    return { text: ctx.args.join(" "), words: true };
  }
  const text = source === undefined ? await ctx.io.readAll() : await readInput(ctx.io, source);
  if (text === null || text.trim() === "") {
    throw new UsageError(`give the ${what}: as words, with --in <file>, or pipe it in`);
  }
  return { text, words: false };
}

/** The JSON body of a command: `--in <file|->`, else piped standard input. */
async function givenJson(ctx: Context): Promise<Json> {
  const body = await readJsonInput(ctx.io, ctx.flags.string("in") ?? "-");
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    throw new UsageError("the body must be a JSON object");
  }
  return body as Json;
}

const modelOf = (ctx: Context): { model?: string } => {
  const model = ctx.flags.string("model");
  return model === undefined ? {} : { model };
};

function needModel(ctx: Context): string {
  const model = ctx.flags.string("model");
  if (model === undefined) {
    throw new UsageError("--model is required");
  }
  return model;
}

/** The numeric flags that are set, under their wire names. */
function numbers(ctx: Context, names: Readonly<Record<string, string>>): Json {
  return Object.fromEntries(Object.entries(names).flatMap(([flagName, wire]) => (ctx.flags.number(flagName) === undefined ? [] : [[wire, ctx.flags.number(flagName)]])));
}

/** Streams a chunk iterator: with --json one compact JSON line per chunk, else `pieceOf` of each chunk as text. */
async function writeStream<T>(ctx: Context, stream: AiStream<T>, pieceOf: (chunk: T) => string | undefined): Promise<void> {
  let wrote = false;
  for await (const chunk of stream) {
    if (ctx.json) {
      ctx.io.stdout(`${JSON.stringify(chunk)}\n`);
      continue;
    }
    const piece = pieceOf(chunk);
    if (piece !== undefined && piece !== "") {
      ctx.io.stdout(piece);
      wrote = true;
    }
  }
  if (wrote) {
    ctx.io.stdout("\n");
  }
  if (stream.generationId !== null) {
    ctx.note(`generation ${stream.generationId}`);
  }
}

/** Streams when asked: by default for a person, only on an explicit --stream with --json. */
const wantsStream = (ctx: Context): boolean => (ctx.json ? ctx.flags.bool("stream") : ctx.flags.has("stream") ? ctx.flags.bool("stream") : true);

const note = (ctx: Context, generationId: string | null): void => {
  if (generationId !== null) {
    ctx.note(`generation ${generationId}`);
  }
};

const pretty = (value: unknown): string => JSON.stringify(value, null, 2);

const isBytes = (value: unknown): value is AiBytes => typeof value === "object" && value !== null && (value as { bytes?: unknown }).bytes instanceof Uint8Array;

/** Writes an AiBytes answer (never to a terminal) and prints what was written; --json prints the summary, not the bytes. */
function deliverBytes(ctx: Context, data: AiBytes, out: string | undefined): void {
  const summary = { contentType: data.contentType, bytes: data.bytes.length, out: out ?? null };
  if (!ctx.json || out !== undefined) {
    writeOutput(ctx.io, out, data.bytes);
  }
  if (out !== undefined || ctx.json) {
    ctx.print(summary, () => `wrote ${bytesLabel(data.bytes.length)} (${data.contentType ?? "unknown type"}) to ${out}`);
  }
}

const sleep = (ms: number, signal: AbortSignal | undefined): Promise<void> =>
  new Promise((resolve, reject) => {
    const onAbort = (): void => {
      clearTimeout(timer);
      reject(new AgentError({ code: CLIENT_ERROR_CODES.aborted, message: "The call was aborted" }));
    };
    const timer = setTimeout(() => {
      signal?.removeEventListener("abort", onAbort);
      resolve();
    }, ms);
    if (signal?.aborted === true) {
      onAbort();
      return;
    }
    signal?.addEventListener("abort", onAbort, { once: true });
  });

const WAIT_FLAGS = [
  flag("wait", "boolean", "Wait until the job ends, with a progress line on standard error per poll"),
  flag("interval", "number", "--wait: seconds between polls (default 2)", { value: "<s>" }),
  flag("timeout", "number", "--wait: give up after this many seconds (default 600)", { value: "<s>" }),
];

/** Polls a job until it is terminal, one note per poll (status and elapsed seconds). Resolves to the last job. */
async function pollJob(ctx: Context, label: string, get: (id: string, options: AiCallOptions) => Promise<AiResponse<AiJob>>, id: string): Promise<AiJob> {
  const intervalMs = (ctx.flags.number("interval") ?? 2) * 1000;
  const timeoutMs = (ctx.flags.number("timeout") ?? 600) * 1000;
  const started = Date.now();
  for (;;) {
    const { data } = await get(id, callOptions(ctx));
    const elapsed = Math.round((Date.now() - started) / 1000);
    ctx.note(`${label} ${id}: ${data.status ?? "unknown"} (${elapsed}s)`);
    if (data.status !== undefined && TERMINAL_JOB_STATUSES.includes(data.status)) {
      return data;
    }
    if (Date.now() - started + intervalMs > timeoutMs) {
      throw new AgentError({ code: CLIENT_ERROR_CODES.pollTimeout, message: `The ${label} ${id} was not terminal after ${elapsed}s (last status: ${data.status ?? "unknown"})` });
    }
    await sleep(intervalMs, ctx.io.signal);
  }
}

/** A job that ended without a result is a failed command. */
const SUCCESS_STATUSES: readonly string[] = ["completed", "succeeded"];
const jobExit = (job: AiJob): number => (job.status === undefined || SUCCESS_STATUSES.includes(job.status) ? EXIT.ok : EXIT.failure);
const jobHuman = (job: AiJob): string => `${job.id}  ${job.status ?? "unknown"}`;

// ---------------------------------------------------------------- reading the system

const MODEL_KINDS = ["text", "other", "embedding", "rerank", "image", "video", "speech", "transcription"] as const;

const models: Command = {
  path: ["ai", "models"],
  summary: "The models of the model API: id, name, context length",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  needsServer: true,
  flags: [
    flag("kind", "string", `Only the models of one kind: ${MODEL_KINDS.join(", ")}`, { value: "<kind>" }),
    flag("output-modalities", "string", "Only models with these output modalities, comma separated (text, image, embeddings, ...)", { value: "<list>" }),
    flag("modality", "string", "Same as --output-modalities", { value: "<list>" }),
  ],
  examples: ["agha ai models", "agha ai models --modality image", "agha ai models --kind embedding"],
  async run(ctx) {
    const kind = ctx.flags.string("kind");
    if (kind !== undefined && !(MODEL_KINDS as readonly string[]).includes(kind)) {
      throw new UsageError(`unknown kind ${kind}: use one of ${MODEL_KINDS.join(", ")}`);
    }
    const modalities = ctx.flags.string("output-modalities") ?? ctx.flags.string("modality");
    const perKind: Readonly<Record<string, Pick<AiClient["embeddings"], "models">>> = {
      embedding: ctx.ai.embeddings,
      rerank: ctx.ai.rerank,
      image: ctx.ai.images,
      video: ctx.ai.videos,
      speech: ctx.ai.speech,
      transcription: ctx.ai.transcriptions,
    };
    const lister = kind === undefined ? undefined : perKind[kind];
    const { data } = lister !== undefined ? await lister.models(callOptions(ctx)) : await ctx.ai.models.list(modalities === undefined ? {} : { outputModalities: modalities }, callOptions(ctx));
    const rows = (data.data ?? []) as readonly ModelRow[];
    ctx.print(data, () => orNone(renderTable(["id", "name", "context"], rows.map((m) => [m.id, m.name ?? "-", m.context_length ?? "-"])), rows.length, "models"));
  },
};

const endpoints: Command = {
  path: ["ai", "models", "endpoints"],
  summary: "The provider endpoints of one model",
  usage: "<author/slug>",
  min: 1,
  max: 1,
  client: true,
  needsServer: true,
  flags: [],
  examples: ["agha ai models endpoints acme/big"],
  async run(ctx) {
    const parts = ctx.args[0]!.split("/");
    if (parts.length !== 2 || parts.some((part) => part === "")) {
      throw new UsageError("the model is author/slug, such as acme/big");
    }
    const { data } = await ctx.ai.models.endpoints(parts[0]!, parts[1]!, callOptions(ctx));
    ctx.print(data, () => pretty(data));
  },
};

const capabilities: Command = {
  path: ["ai", "capabilities"],
  summary: "The kinds of the model API: category, path, whether implemented and why not",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  needsServer: true,
  flags: [],
  examples: ["agha ai capabilities"],
  async run(ctx) {
    const { data } = await ctx.ai.capabilities.get(callOptions(ctx));
    ctx.print(data, () =>
      orNone(renderTable(["kind", "category", "path", "implemented", "blocker"], data.kinds.map((k) => [k.id, k.category, k.paths.join(", "), k.implemented ? "yes" : "no", k.blocker ?? "-"])), data.kinds.length, "kinds"),
    );
  },
};

const generation: Command = {
  path: ["ai", "generation"],
  summary: "The record of one generation by its id (--content: what it was given and answered)",
  usage: "<id>",
  min: 1,
  max: 1,
  client: true,
  needsServer: true,
  flags: [flag("content", "boolean", "The stored prompt and answer instead of the record")],
  examples: ["agha ai generation gen-7", "agha ai generation gen-7 --content"],
  async run(ctx) {
    const id = ctx.args[0]!;
    const { data } = ctx.flags.bool("content") ? await ctx.ai.generation.content(id, callOptions(ctx)) : await ctx.ai.generation.get(id, callOptions(ctx));
    // the record is a nested document: JSON is its readable form
    ctx.print(data, () => pretty(data));
  },
};

// ---------------------------------------------------------------- text kinds

const textOf = (content: unknown): string => (typeof content === "string" ? content : JSON.stringify(content ?? ""));

const chat: Command = {
  path: ["ai", "chat"],
  summary: "One chat completion: prints the text; the generation id goes to standard error",
  usage: "[message...]",
  min: 0,
  max: Infinity,
  client: true,
  needsServer: true,
  flags: [MODEL_FLAG, flag("system", "string", "A system message", { value: "<text>" }), IN_FLAG, STREAM_FLAG],
  examples: ['agha ai chat --model acme/big "say hi"', 'agha ai chat --json "say hi"', "agha ai chat --in question.txt", "echo hi | agha ai chat --json --stream"],
  async run(ctx) {
    const { text } = await givenText(ctx, "message");
    const system = ctx.flags.string("system");
    const request = {
      messages: [...(system === undefined ? [] : [{ role: "system" as const, content: system }]), { role: "user" as const, content: text }],
      ...modelOf(ctx),
    };
    if (!wantsStream(ctx)) {
      const { data, generationId } = await ctx.ai.chat.completions.create(request, callOptions(ctx));
      ctx.print(data, () => textOf((data.choices?.[0] as { message?: { content?: unknown } } | undefined)?.message?.content ?? ""));
      note(ctx, generationId);
      return;
    }
    const stream = await ctx.ai.chat.completions.stream(request, callOptions(ctx));
    await writeStream(ctx, stream, (chunk) => {
      const piece = (chunk as { choices?: readonly { delta?: { content?: unknown } }[] }).choices?.[0]?.delta?.content;
      return typeof piece === "string" ? piece : undefined;
    });
  },
};

/** The text of a Responses answer: the output_text parts of its message items. */
function responsesText(data: unknown): string {
  const output = ((data as { output?: readonly { content?: readonly { type?: string; text?: string }[] }[] }).output ?? []).flatMap((item) => item.content ?? []);
  return output.flatMap((part) => (typeof part.text === "string" ? [part.text] : [])).join("");
}

/** The text of a Messages answer: its text blocks. */
function messagesText(data: unknown): string {
  return ((data as { content?: readonly { type?: string; text?: string }[] }).content ?? []).flatMap((block) => (typeof block.text === "string" ? [block.text] : [])).join("");
}

const responses: Command = {
  path: ["ai", "responses"],
  summary: "One Responses API call: prints the output text",
  usage: "[input...]",
  min: 0,
  max: Infinity,
  client: true,
  needsServer: true,
  flags: [MODEL_FLAG, flag("system", "string", "Instructions for the model", { value: "<text>" }), IN_FLAG, STREAM_FLAG],
  examples: ['agha ai responses --model acme/big "say hi"', "agha ai responses --in question.txt --json"],
  async run(ctx) {
    const { text } = await givenText(ctx, "input");
    const system = ctx.flags.string("system");
    const request = asBody({ input: text, ...(system === undefined ? {} : { instructions: system }), ...modelOf(ctx) });
    if (!wantsStream(ctx)) {
      const { data, generationId } = await ctx.ai.responses.create(request, callOptions(ctx));
      ctx.print(data, () => responsesText(data));
      note(ctx, generationId);
      return;
    }
    const stream = await ctx.ai.responses.stream(request, callOptions(ctx));
    await writeStream(ctx, stream, (event) => {
      const e = event as { type?: string; delta?: unknown };
      return e.type === "response.output_text.delta" && typeof e.delta === "string" ? e.delta : undefined;
    });
  },
};

const messages: Command = {
  path: ["ai", "messages"],
  summary: "One Messages API call: prints the text blocks",
  usage: "[text...]",
  min: 0,
  max: Infinity,
  client: true,
  needsServer: true,
  flags: [MODEL_FLAG, flag("system", "string", "A system prompt", { value: "<text>" }), flag("max-tokens", "number", "The answer's token limit (default 1024)", { value: "<n>" }), IN_FLAG, STREAM_FLAG],
  examples: ['agha ai messages --model acme/big "say hi"', 'agha ai messages --max-tokens 200 --json "say hi"'],
  async run(ctx) {
    const { text } = await givenText(ctx, "text");
    const system = ctx.flags.string("system");
    const request = asBody({
      max_tokens: ctx.flags.number("max-tokens") ?? 1024,
      messages: [{ role: "user", content: text }],
      ...(system === undefined ? {} : { system }),
      ...modelOf(ctx),
    });
    if (!wantsStream(ctx)) {
      const { data, generationId } = await ctx.ai.messages.create(request, callOptions(ctx));
      ctx.print(data, () => messagesText(data));
      note(ctx, generationId);
      return;
    }
    const stream = await ctx.ai.messages.stream(request, callOptions(ctx));
    await writeStream(ctx, stream, (event) => {
      const e = event as { type?: string; delta?: { text?: unknown } };
      return e.type === "content_block_delta" && typeof e.delta?.text === "string" ? e.delta.text : undefined;
    });
  },
};

// ---------------------------------------------------------------- vectors and judgement

const embed: Command = {
  path: ["ai", "embed"],
  summary: "Embeddings of a text (words: one text; --in or a pipe: one text per line): index and dimensions",
  usage: "[text...]",
  min: 0,
  max: Infinity,
  client: true,
  needsServer: true,
  flags: [MODEL_FLAG, flag("dimensions", "number", "Ask for vectors of this size", { value: "<n>" }), IN_FLAG],
  examples: ['agha ai embed --model acme/embed "hello world"', "agha ai embed --model acme/embed --in lines.txt --json"],
  async run(ctx) {
    const given = await givenText(ctx, "text");
    const input = given.words ? [given.text] : given.text.split(/\r?\n/).filter((line) => line.trim() !== "");
    const { data } = await ctx.ai.embeddings.create(asBody({ model: needModel(ctx), input, ...numbers(ctx, { dimensions: "dimensions" }) }), callOptions(ctx));
    ctx.print(data, () =>
      orNone(renderTable(["index", "dimensions"], data.data.map((row, position) => [row.index ?? position, Array.isArray(row.embedding) ? row.embedding.length : "-"])), data.data.length, "embeddings"),
    );
  },
};

/** Documents as a JSON array (strings or objects), else one per non-empty line. */
function parseDocuments(text: string): unknown[] {
  try {
    const parsed: unknown = JSON.parse(text);
    if (Array.isArray(parsed)) {
      return parsed;
    }
  } catch {
    // not JSON: lines of text
  }
  return text.split(/\r?\n/).filter((line) => line.trim() !== "");
}

const rerank: Command = {
  path: ["ai", "rerank"],
  summary: "Rank documents against a query: rank, index, score",
  usage: "<query...>",
  min: 1,
  max: Infinity,
  client: true,
  needsServer: true,
  flags: [
    MODEL_FLAG,
    flag("documents", "string", "The documents: a JSON array of strings or objects, or lines of text (a file, or - for standard input)", { value: "<file|->" }),
    flag("top-n", "number", "Only the best n", { value: "<n>" }),
  ],
  examples: ['agha ai rerank --model acme/rank --documents docs.json "best pasta"'],
  async run(ctx) {
    const source = ctx.flags.string("documents");
    if (source === undefined) {
      throw new UsageError("--documents is required");
    }
    const documents = parseDocuments(await readInput(ctx.io, source));
    if (documents.length === 0) {
      throw new UsageError("--documents has no documents");
    }
    const { data } = await ctx.ai.rerank.create(asBody({ model: needModel(ctx), query: ctx.args.join(" "), documents, ...numbers(ctx, { "top-n": "top_n" }) }), callOptions(ctx));
    ctx.print(data, () =>
      orNone(
        renderTable(["rank", "index", "score", "document"], data.results.map((r, rank) => [rank + 1, r.index, r.relevance_score, inline(r.document.text ?? r.document.image ?? "", 60)])),
        data.results.length,
        "results",
      ),
    );
  },
};

const QUESTION = "question";
const QUESTION_TYPES = ["noul", "choice", "score"] as const;
const DIALECT_SYSTEMONE = "systemone";

/** The decisions body from the convenience flags: one question named `question`; the state is what is judged. */
function decisionBody(ctx: Context): Json {
  const text = ctx.flags.string("question");
  const state = ctx.flags.string("state");
  if (text === undefined || state === undefined) {
    throw new UsageError("give --in <body>, or --question <text> and --state <text> (and --type, --choices)");
  }
  const type = ctx.flags.string("type") ?? "noul";
  if (!(QUESTION_TYPES as readonly string[]).includes(type)) {
    throw new UsageError(`unknown --type ${type}: use one of ${QUESTION_TYPES.join(", ")}`);
  }
  const choices = (ctx.flags.string("choices") ?? "").split(",").map((c) => c.trim()).filter((c) => c !== "");
  if (type !== "noul" && choices.length === 0) {
    throw new UsageError(`--type ${type} needs --choices a,b,c`);
  }
  const criteria = type === "choice" ? { criteria: Object.fromEntries(choices.map((c) => [c, null])) } : type === "score" ? { criteria: choices } : {};
  return { model: needModel(ctx), state, questions: { [QUESTION]: { type, instructions: text, ...criteria } } };
}

const decide: Command = {
  path: ["ai", "decide"],
  summary: "A judgement: one or more questions answered about a state (noul, choice, score)",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  needsServer: true,
  flags: [
    IN_FLAG,
    MODEL_FLAG,
    flag("question", "string", "The question (one question named question)", { value: "<text>" }),
    flag("type", "string", `The question type: ${QUESTION_TYPES.join(", ")} (default noul)`, { value: "<type>" }),
    flag("choices", "string", "choice: the choices; score: the criteria, comma separated", { value: "<a,b,c>" }),
    flag("state", "string", "The text to judge", { value: "<text>" }),
    flag("dialect", "string", `The request dialect: ${DIALECT_SYSTEMONE} sends the systemone route`, { value: "<name>" }),
  ],
  examples: ['agha ai decide --model acme/big --question "is it polite?" --state "thanks a lot"', "agha ai decide --in decision.json --json"],
  async run(ctx) {
    const dialect = ctx.flags.string("dialect");
    if (dialect !== undefined && dialect !== DIALECT_SYSTEMONE) {
      throw new UsageError(`unknown --dialect ${dialect}: use ${DIALECT_SYSTEMONE}`);
    }
    const source = ctx.flags.string("in");
    if (source !== undefined && ["question", "type", "choices", "state"].some((name) => ctx.flags.has(name))) {
      throw new UsageError("--in gives the whole body: drop --question, --type, --choices and --state");
    }
    const body = source === undefined ? decisionBody(ctx) : { ...modelOf(ctx), ...(await givenJson(ctx)) };
    const request = asBody(body);
    const { data } = dialect === DIALECT_SYSTEMONE ? await ctx.ai.systemone.create(request, callOptions(ctx)) : await ctx.ai.decisions.create(request, callOptions(ctx));
    ctx.print(data, () => {
      const answers = Object.entries((data as { answers?: Record<string, Json> }).answers ?? {});
      return orNone(renderTable(["question", "type", "answer"], answers.map(([name, a]) => [name, String(a.type ?? "-"), inline(a.choice ?? a.noul ?? a.score ?? a, 60)])), answers.length, "answers");
    });
  },
};

const extract: Command = {
  path: ["ai", "extract"],
  summary: "Extract fields from a state: the body is JSON; --schema supplies the fields",
  usage: "",
  min: 0,
  max: 0,
  client: true,
  needsServer: true,
  flags: [IN_FLAG, MODEL_FLAG, flag("schema", "string", "A JSON file of fields ({ name: { type: text, ... } }), merged into the body's fields", { value: "<file>" })],
  examples: ["agha ai extract --in request.json", "agha ai extract --in request.json --schema fields.json --model acme/big"],
  async run(ctx) {
    const body: Json = { ...modelOf(ctx), ...(await givenJson(ctx)) };
    const schema = ctx.flags.string("schema");
    if (schema !== undefined) {
      const fields = await readJsonInput(ctx.io, schema);
      if (typeof fields !== "object" || fields === null || Array.isArray(fields)) {
        throw new UsageError("--schema must be a JSON object of fields");
      }
      body.fields = { ...(body.fields as Json | undefined), ...fields };
    }
    const { data } = await ctx.ai.extractions.create(asBody(body), callOptions(ctx));
    ctx.print(data, () => pretty(data));
  },
};

// ---------------------------------------------------------------- media

/** Where the images go: a folder (existing, or the path ends with a separator) gets image-<i>.<ext>; one image a file; several `<out>-<i><ext>`. */
function imagePaths(out: string, count: number): string[] {
  const folder = /[\\/]$/.test(out) || (existsSync(out) && statSync(out).isDirectory());
  if (folder) {
    mkdirSync(out, { recursive: true });
    return Array.from({ length: count }, (_, i) => join(out, `image-${i + 1}.png`));
  }
  if (count === 1) {
    return [out];
  }
  const ext = extname(out);
  return Array.from({ length: count }, (_, i) => `${out.slice(0, out.length - ext.length)}-${i + 1}${ext === "" ? ".png" : ext}`);
}

const image: Command = {
  path: ["ai", "image"],
  summary: "Generate images: urls are printed, inline images are written to --out",
  usage: "[prompt...]",
  min: 0,
  max: Infinity,
  client: true,
  needsServer: true,
  flags: [
    MODEL_FLAG,
    flag("n", "number", "How many images", { value: "<n>" }),
    flag("size", "string", "The size, such as 1024x1024", { value: "<WxH>" }),
    flag("out", "string", "Where inline images go: a file (one image), <out>-<i> files, or a folder", { value: "<file|dir>" }),
    IN_FLAG,
    flag("job", "boolean", "Create an image job instead of a synchronous call"),
    flag("wait", "boolean", "--job: wait until the job ends"),
    flag("interval", "number", "--wait: seconds between polls (default 2)", { value: "<s>" }),
    flag("timeout", "number", "--wait: give up after this many seconds (default 600)", { value: "<s>" }),
  ],
  examples: ['agha ai image --model acme/pic --out cat.png "a cat"', 'agha ai image --model acme/pic --job --wait "a cat"'],
  async run(ctx) {
    const { text } = await givenText(ctx, "prompt");
    const size = ctx.flags.string("size");
    const request = asBody({ model: needModel(ctx), prompt: text, ...numbers(ctx, { n: "n" }), ...(size === undefined ? {} : { size }) });
    if (ctx.flags.bool("job")) {
      const created = await ctx.ai.images.jobs.create(request, callOptions(ctx));
      const job = ctx.flags.bool("wait") ? await pollJob(ctx, "image job", (id, options) => ctx.ai.images.jobs.get(id, options), created.data.id) : created.data;
      ctx.print(job, () => jobHuman(job));
      return jobExit(job);
    }
    const { data, generationId } = await ctx.ai.images.create(request, callOptions(ctx));
    const items = (data.data ?? []) as readonly { b64_json?: string; url?: string }[];
    const inline64 = items.filter((item) => typeof item.b64_json === "string");
    const out = ctx.flags.string("out");
    const written = out !== undefined && inline64.length > 0 ? imagePaths(out, inline64.length) : [];
    written.forEach((path, i) => {
      try {
        writeFileSync(path, Buffer.from(inline64[i]!.b64_json!, "base64"));
      } catch (error) {
        throw new UsageError(`cannot write ${path}: ${(error as Error).message}`);
      }
    });
    ctx.print(data, () =>
      orNone(
        items
          .map((item, i) => (item.url !== undefined ? item.url : written.length > 0 ? `wrote ${written[inline64.indexOf(item)]}` : `image ${i + 1}: inline data (pass --out to save it)`))
          .join("\n"),
        items.length,
        "images",
      ),
    );
    note(ctx, generationId);
  },
};

const videoFlags = [...WAIT_FLAGS, flag("out", "string", "--wait: download the finished video to this file", { value: "<file>" })];

/** Downloads the content of a finished video to `out` (never to a terminal). */
async function saveVideo(ctx: Context, id: string, out: string | undefined): Promise<void> {
  const { data } = await ctx.ai.videos.content(id, callOptions(ctx));
  deliverBytes(ctx, data, out);
}

const video: Command = {
  path: ["ai", "video"],
  summary: "Generate a video (a job): --wait polls it and --out downloads it; also `video get <id>` and `video content <id>`",
  usage: "[prompt...]",
  min: 0,
  max: Infinity,
  client: true,
  needsServer: true,
  flags: [MODEL_FLAG, IN_FLAG, ...videoFlags],
  examples: ['agha ai video --model acme/film --wait --out clip.mp4 "a cat on a wall"', 'agha ai video --model acme/film --json "a cat on a wall"'],
  async run(ctx) {
    const out = ctx.flags.string("out");
    if (out !== undefined && !ctx.flags.bool("wait")) {
      throw new UsageError("--out needs --wait: the video exists only when the job ends");
    }
    const { text } = await givenText(ctx, "prompt");
    const created = await ctx.ai.videos.create(asBody({ model: needModel(ctx), prompt: text }), callOptions(ctx));
    const job = ctx.flags.bool("wait") ? await pollJob(ctx, "video", (id, options) => ctx.ai.videos.get(id, options), created.data.id) : created.data;
    ctx.print(job, () => jobHuman(job));
    if (jobExit(job) === EXIT.ok && out !== undefined) {
      await saveVideo(ctx, job.id, out);
    }
    return jobExit(job);
  },
};

const videoGet: Command = {
  path: ["ai", "video", "get"],
  summary: "The state of a video job (--wait: until it ends)",
  usage: "<id>",
  min: 1,
  max: 1,
  client: true,
  needsServer: true,
  flags: WAIT_FLAGS,
  examples: ["agha ai video get vid-1 --wait"],
  async run(ctx) {
    const id = ctx.args[0]!;
    const job = ctx.flags.bool("wait") ? await pollJob(ctx, "video", (jobId, options) => ctx.ai.videos.get(jobId, options), id) : (await ctx.ai.videos.get(id, callOptions(ctx))).data;
    ctx.print(job, () => jobHuman(job));
    return jobExit(job);
  },
};

const videoContent: Command = {
  path: ["ai", "video", "content"],
  summary: "Download the finished video of a job",
  usage: "<id>",
  min: 1,
  max: 1,
  client: true,
  needsServer: true,
  flags: [OUT_FLAG],
  examples: ["agha ai video content vid-1 --out clip.mp4"],
  async run(ctx) {
    await saveVideo(ctx, ctx.args[0]!, ctx.flags.string("out"));
  },
};

const speech: Command = {
  path: ["ai", "speech"],
  summary: "Text to speech: the audio goes to --out (never to a terminal)",
  usage: "[text...]",
  min: 0,
  max: Infinity,
  client: true,
  needsServer: true,
  flags: [
    MODEL_FLAG,
    flag("voice", "string", "The voice", { value: "<voice>" }),
    flag("format", "string", "The audio format (mp3, wav, ...)", { value: "<format>" }),
    OUT_FLAG,
    IN_FLAG,
  ],
  examples: ['agha ai speech --model acme/voice --voice alloy --out hello.mp3 "hello"'],
  async run(ctx) {
    const { text } = await givenText(ctx, "text");
    const voice = ctx.flags.string("voice");
    const format = ctx.flags.string("format");
    const { data } = await ctx.ai.speech.create(asBody({ model: needModel(ctx), input: text, ...(voice === undefined ? {} : { voice }), ...(format === undefined ? {} : { response_format: format }) }), callOptions(ctx));
    deliverBytes(ctx, data, ctx.flags.string("out"));
  },
};

const transcribe: Command = {
  path: ["ai", "transcribe"],
  summary: "Speech to text of an audio file (sent as base64 in the JSON form of the route: the SDK sends JSON only)",
  usage: "<audio-file>",
  min: 1,
  max: 1,
  client: true,
  needsServer: true,
  flags: [MODEL_FLAG, flag("language", "string", "The spoken language, such as en", { value: "<l>" }), flag("format", "string", "The audio format when the file name has no extension (or - is read)", { value: "<ext>" })],
  examples: ["agha ai transcribe --model acme/ear talk.mp3", "agha ai transcribe --model acme/ear --language en talk.wav --json"],
  async run(ctx) {
    const source = ctx.args[0]!;
    const format = ctx.flags.string("format") ?? extname(source).slice(1).toLowerCase();
    if (format === "") {
      throw new UsageError("cannot tell the audio format: pass --format <ext>");
    }
    const audio = await readInputBytes(ctx.io, source);
    const language = ctx.flags.string("language");
    const request = { model: needModel(ctx), input_audio: { data: Buffer.from(audio).toString("base64"), format }, ...(language === undefined ? {} : { language }) };
    const { data } = await ctx.ai.transcriptions.create(request, callOptions(ctx));
    ctx.print(data, () => data.text ?? "");
  },
};

// ---------------------------------------------------------------- any kind

type CallKind = {
  create(ai: AiClient, body: never, options: AiCallOptions): Promise<AiResponse<unknown>>;
  stream?(ai: AiClient, body: never, options: AiCallOptions): Promise<AiStream<unknown>>;
};

/** The kind ids of `ai capabilities` and the SDK method that serves each. */
const CALL_KINDS: Readonly<Record<string, CallKind>> = {
  chat: { create: (ai, body, o) => ai.chat.completions.create(body, o), stream: (ai, body, o) => ai.chat.completions.stream(body, o) },
  responses: { create: (ai, body, o) => ai.responses.create(body, o), stream: (ai, body, o) => ai.responses.stream(body, o) },
  messages: { create: (ai, body, o) => ai.messages.create(body, o), stream: (ai, body, o) => ai.messages.stream(body, o) },
  image: { create: (ai, body, o) => ai.images.create(body, o) },
  video: { create: (ai, body, o) => ai.videos.create(body, o) },
  speech: { create: (ai, body, o) => ai.speech.create(body, o) },
  transcription: { create: (ai, body, o) => ai.transcriptions.create(body, o) },
  decision: { create: (ai, body, o) => ai.decisions.create(body, o) },
  extraction: { create: (ai, body, o) => ai.extractions.create(body, o) },
  embedding: { create: (ai, body, o) => ai.embeddings.create(body, o) },
  rerank: { create: (ai, body, o) => ai.rerank.create(body, o) },
};

const call: Command = {
  path: ["ai", "call"],
  summary: "Call any implemented kind of `ai capabilities` with a JSON body",
  usage: "<kind>",
  min: 1,
  max: 1,
  client: true,
  needsServer: true,
  flags: [IN_FLAG, STREAM_FLAG, OUT_FLAG],
  examples: ["agha ai call embedding --in body.json", "echo '{\"messages\":[]}' | agha ai call chat --stream --json"],
  async run(ctx) {
    const id = ctx.args[0]!;
    const kind = CALL_KINDS[id];
    const known = (await ctx.ai.capabilities.get(callOptions(ctx))).data.kinds.find((k) => k.id === id);
    if (known === undefined || kind === undefined) {
      throw new UsageError(`unknown kind ${id}: use one of ${Object.keys(CALL_KINDS).join(", ")}`);
    }
    if (!known.implemented) {
      throw new UsageError(`kind ${id} is not implemented: ${known.blocker ?? "no reason given"}`);
    }
    const body = asBody(await givenJson(ctx));
    if (ctx.flags.bool("stream")) {
      if (kind.stream === undefined) {
        throw new UsageError(`kind ${id} does not stream`);
      }
      const stream = await kind.stream(ctx.ai, body, callOptions(ctx));
      // a stream of any kind is shown as JSON lines
      for await (const chunk of stream) {
        ctx.io.stdout(`${JSON.stringify(chunk)}\n`);
      }
      note(ctx, stream.generationId);
      return;
    }
    const { data, generationId } = await kind.create(ctx.ai, body, callOptions(ctx));
    if (isBytes(data)) {
      deliverBytes(ctx, data, ctx.flags.string("out"));
    } else if (ctx.flags.string("out") !== undefined) {
      const written = writeOutput(ctx.io, ctx.flags.string("out"), `${pretty(data)}\n`);
      ctx.print({ out: written }, () => `wrote ${written}`);
    } else {
      ctx.print(data, () => pretty(data));
    }
    note(ctx, generationId);
  },
};

export const AI_COMMANDS: readonly Command[] = [
  models,
  endpoints,
  capabilities,
  chat,
  responses,
  messages,
  embed,
  rerank,
  decide,
  extract,
  image,
  video,
  videoGet,
  videoContent,
  speech,
  transcribe,
  call,
  generation,
];
