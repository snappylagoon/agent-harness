// Pure script engine of the stress mock provider (docs/specs/investigations/2026-12-23-stress-test-design.md, section 2).
// No I/O, no timers, no globals, no Date, no Math.random: every draw comes from a seeded PRNG, so a plan replays.
// Spelling: the script JSON (also the `@stress {json}` control line) is camelCase, as the design grammar shows.
import { ChatFinishReason } from "@agent-harness/core";
import { z } from "zod";

export const StressLatencyKind = { Fixed: "fixed", Uniform: "uniform", Lognormal: "lognormal" } as const;
export type StressLatencyKind = (typeof StressLatencyKind)[keyof typeof StressLatencyKind];

export const StressFaultKind = {
  Http429: "http_429",
  Http500: "http_500",
  Validation: "validation",
  StreamCut: "stream_cut",
  TruncatedArgs: "truncated_args",
  Hang: "hang",
  SlowDrip: "slow_drip",
} as const;
export type StressFaultKind = (typeof StressFaultKind)[keyof typeof StressFaultKind];

export const StressFaultAt = { BeforeFirstChunk: "before_first_chunk", MidText: "mid_text", MidToolArgs: "mid_tool_args" } as const;
export type StressFaultAt = (typeof StressFaultAt)[keyof typeof StressFaultAt];

/** How a script continues once its steps are used up in one user turn. */
export const StressContinue = { Cycle: "cycle", RepeatLast: "repeat_last", Stop: "stop" } as const;
export type StressContinue = (typeof StressContinue)[keyof typeof StressContinue];

export const StressEventKind = {
  ThinkingDelta: "thinking_delta",
  TextDelta: "text_delta",
  ToolCallStart: "tool_call_start",
  ToolArgsDelta: "tool_args_delta",
  Finish: "finish",
  Fault: "fault",
} as const;
export type StressEventKind = (typeof StressEventKind)[keyof typeof StressEventKind];

export const StressSelectSource = { Control: "control", Metadata: "metadata", Default: "default" } as const;
export type StressSelectSource = (typeof StressSelectSource)[keyof typeof StressSelectSource];

/** The first line of a first user message starts with this marker, then a JSON object. */
export const STRESS_CONTROL_MARKER = "@stress";
export const STRESS_SLOW_DRIP_MS = 2000;
export const STRESS_MAX_LATENCY_MS = 600_000;
export const STRESS_MAX_TEXT_CHARS = 8_000_000;
const DEFAULT_DELTA_CHARS = 24;
const DEFAULT_DELTA_MS = 15;
const DEFAULT_JITTER = 0.3;
const ARGS_PIECE_CHARS = 16;

const nonNegative = z.number().finite().nonnegative();

const LatencySchema = z.discriminatedUnion("kind", [
  z.object({ kind: z.literal(StressLatencyKind.Fixed), ms: nonNegative, firstTokenMs: nonNegative.optional() }).strict(),
  z.object({ kind: z.literal(StressLatencyKind.Uniform), min: nonNegative, max: nonNegative, firstTokenMs: nonNegative.optional() }).strict(),
  z.object({ kind: z.literal(StressLatencyKind.Lognormal), mu: z.number().finite(), sigma: nonNegative, firstTokenMs: nonNegative.optional() }).strict(),
]);

export const StressStepSchema = z
  .object({
    latency: LatencySchema.optional(),
    stream: z.object({ deltaChars: z.number().int().positive().optional(), deltaMs: nonNegative.optional(), jitter: z.number().min(0).max(1).optional() }).strict().optional(),
    thinking: z.object({ chars: z.number().int().nonnegative().max(STRESS_MAX_TEXT_CHARS), signature: z.boolean().optional() }).strict().optional(),
    text: z.union([z.string(), z.object({ gen: z.literal("lorem"), chars: z.number().int().nonnegative().max(STRESS_MAX_TEXT_CHARS) }).strict()]).optional(),
    tools: z.array(z.object({ name: z.string().min(1), input: z.record(z.string(), z.unknown()).default({}) }).strict()).optional(),
    usage: z.object({ input: z.number().int().nonnegative(), output: z.number().int().nonnegative() }).strict().optional(),
    fault: z
      .object({
        kind: z.enum(Object.values(StressFaultKind) as [StressFaultKind, ...StressFaultKind[]]),
        at: z.enum(Object.values(StressFaultAt) as [StressFaultAt, ...StressFaultAt[]]).optional(),
        p: z.number().min(0).max(1).optional(),
      })
      .strict()
      .optional(),
  })
  .strict();
export type StressStep = z.infer<typeof StressStepSchema>;

export const StressScriptSchema = z
  .object({
    seed: z.union([z.string(), z.number()]).optional(),
    steps: z.array(StressStepSchema).min(1),
    then: z.enum(Object.values(StressContinue) as [StressContinue, ...StressContinue[]]).optional(),
    finalText: z.string().optional(),
  })
  .strict();
export type StressScript = z.infer<typeof StressScriptSchema>;

const ScriptRefSchema = z.object({ script: z.string().min(1) }).strict();

// --- seeded PRNG -----------------------------------------------------------

/** FNV-1a 32-bit hash of a string: the stable hash used for seeds and default script choice. */
export function stressHash(text: string): number {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193) >>> 0;
  }
  return h >>> 0;
}

/** mulberry32: a small seeded PRNG returning floats in [0, 1). */
export function mulberry32(seed: string | number): () => number {
  let a = (typeof seed === "number" ? seed >>> 0 : stressHash(seed)) >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

// --- named default scripts -------------------------------------------------

export const STRESS_DEFAULT_SCRIPTS: Readonly<Record<string, StressScript>> = {
  chat: {
    steps: [{ latency: { kind: "fixed", ms: 40, firstTokenMs: 20 }, thinking: { chars: 300, signature: true }, text: { gen: "lorem", chars: 200 } }],
  },
  chat_long: {
    steps: [{ latency: { kind: "uniform", min: 30, max: 120 }, stream: { deltaChars: 24, deltaMs: 15, jitter: 0.3 }, text: { gen: "lorem", chars: 20_000 } }],
  },
  tools: {
    steps: [
      { tools: [{ name: "file_read", input: { path: "README.md" } }] },
      { tools: [{ name: "bash", input: { command: "echo stress" } }] },
      { text: { gen: "lorem", chars: 300 } },
    ],
    then: StressContinue.Stop,
    finalText: "done",
  },
  fanout: {
    steps: [
      {
        tools: [
          { name: "agent_builder", input: { task: `${STRESS_CONTROL_MARKER} {"script":"chat"}\nreply briefly` } },
          { name: "agent_builder", input: { task: `${STRESS_CONTROL_MARKER} {"script":"chat"}\nreply briefly` } },
          { name: "agent_builder", input: { task: `${STRESS_CONTROL_MARKER} {"script":"chat"}\nreply briefly` } },
        ],
      },
      { text: { gen: "lorem", chars: 200 } },
    ],
    then: StressContinue.Stop,
  },
  thinking: {
    steps: [{ thinking: { chars: 2000, signature: false }, text: { gen: "lorem", chars: 400 } }, { thinking: { chars: 800, signature: true }, text: { gen: "lorem", chars: 400 } }],
  },
  faulty: {
    steps: [{ text: { gen: "lorem", chars: 400 }, fault: { kind: StressFaultKind.Http429, at: StressFaultAt.BeforeFirstChunk, p: 0.1 } }, { text: { gen: "lorem", chars: 400 }, fault: { kind: StressFaultKind.StreamCut, at: StressFaultAt.MidText, p: 0.1 } }],
  },
  big: {
    steps: [{ latency: { kind: "lognormal", mu: 4, sigma: 0.5 }, text: { gen: "lorem", chars: 200_000 } }],
  },
};
export const STRESS_DEFAULT_SCRIPT_NAMES: readonly string[] = Object.keys(STRESS_DEFAULT_SCRIPTS);

/** The default script for a session: a stable hash of the session id picks one name. */
export function defaultScriptName(sessionId: string): string {
  return STRESS_DEFAULT_SCRIPT_NAMES[stressHash(sessionId) % STRESS_DEFAULT_SCRIPT_NAMES.length]!;
}

// --- script selection ------------------------------------------------------

export type StressParse = { kind: "ok"; script: StressScript } | { kind: "none" } | { kind: "error"; message: string };

function resolveParsed(value: unknown): StressParse {
  const ref = ScriptRefSchema.safeParse(value);
  if (ref.success) {
    const named = STRESS_DEFAULT_SCRIPTS[ref.data.script];
    return named ? { kind: "ok", script: named } : { kind: "error", message: `unknown stress script: ${ref.data.script}` };
  }
  const full = StressScriptSchema.safeParse(value);
  return full.success ? { kind: "ok", script: full.data } : { kind: "error", message: full.error.issues.map((i) => `${i.path.join(".")}: ${i.message}`).join("; ") };
}

/** Parse the control line: the first non-empty line of the text, `@stress {json}`. Never throws. */
export function parseControlLine(text: string | undefined): StressParse {
  if (!text) return { kind: "none" };
  const line = text.split(/\r?\n/).find((l) => l.trim().length > 0)?.trim();
  if (!line?.startsWith(STRESS_CONTROL_MARKER)) return { kind: "none" };
  const body = line.slice(STRESS_CONTROL_MARKER.length).trim();
  if (!body) return { kind: "error", message: "empty control line" };
  let json: unknown;
  try {
    json = JSON.parse(body);
  } catch (error) {
    return { kind: "error", message: `bad JSON in control line: ${error instanceof Error ? error.message : String(error)}` };
  }
  return resolveParsed(json);
}

function parseMetadata(value: unknown): StressParse {
  if (value === undefined || value === null || value === "") return { kind: "none" };
  if (typeof value === "string") {
    const named = STRESS_DEFAULT_SCRIPTS[value];
    if (named) return { kind: "ok", script: named };
    try {
      return resolveParsed(JSON.parse(value));
    } catch {
      return { kind: "error", message: `unknown stress script: ${value}` };
    }
  }
  return resolveParsed(value);
}

export type StressSelection = { script: StressScript; source: StressSelectSource; name?: string; error?: string };

/** Order: control line, then session metadata `stress_script`, then the default by hash of the session id. */
export function selectScript(input: { controlText?: string; sessionMetadataScript?: unknown; sessionId: string }): StressSelection {
  let error: string | undefined;
  const control = parseControlLine(input.controlText);
  if (control.kind === "ok") return { script: control.script, source: StressSelectSource.Control };
  if (control.kind === "error") error = control.message;
  const meta = parseMetadata(input.sessionMetadataScript);
  if (meta.kind === "ok") return { script: meta.script, source: StressSelectSource.Metadata, ...(error ? { error } : {}) };
  if (meta.kind === "error") error = error ?? meta.message;
  const name = defaultScriptName(input.sessionId);
  return { script: STRESS_DEFAULT_SCRIPTS[name]!, source: StressSelectSource.Default, name, ...(error ? { error } : {}) };
}

// --- which step to serve ---------------------------------------------------

/**
 * serveCount: model calls already served in the current user turn. hasToolResults: this call follows tool results.
 * A call without tool results starts a new turn and serves step 0.
 */
export function stepFor(script: StressScript, serveCount: number, hasToolResults: boolean): StressStep {
  const steps = script.steps;
  const index = hasToolResults ? Math.max(0, serveCount) : 0;
  if (index < steps.length) return steps[index]!;
  switch (script.then ?? StressContinue.RepeatLast) {
    case StressContinue.Cycle:
      return steps[index % steps.length]!;
    case StressContinue.Stop:
      return { text: script.finalText ?? "done" };
    default:
      return steps[steps.length - 1]!;
  }
}

// --- planning --------------------------------------------------------------

export type StressEvent = {
  afterMs: number;
  kind: StressEventKind;
  text?: string;
  signature?: string;
  index?: number;
  id?: string;
  name?: string;
  finishReason?: ChatFinishReason;
  usage?: { input: number; output: number };
  fault?: StressFaultKind;
};
export type StressPlan = StressEvent[];

const LOREM = "lorem ipsum dolor sit amet consectetur adipiscing elit sed do eiusmod tempor incididunt ut labore et dolore magna aliqua enim ad minim veniam quis nostrud exercitation ullamco laboris nisi aliquip ex ea commodo consequat".split(" ");

/** Deterministic filler text of exactly `chars` characters. */
export function loremText(chars: number, rng: () => number): string {
  const parts: string[] = [];
  let len = 0;
  while (len < chars) {
    const word = LOREM[Math.floor(rng() * LOREM.length)]!;
    parts.push(word);
    len += word.length + 1;
  }
  return parts.join(" ").slice(0, chars).padEnd(chars, ".");
}

function chunksOf(text: string, size: number): string[] {
  const out: string[] = [];
  for (let i = 0; i < text.length; i += size) out.push(text.slice(i, i + size));
  return out;
}

function drawLatency(step: StressStep, rng: () => number): number {
  const lat = step.latency;
  let ms = 0;
  if (lat?.kind === StressLatencyKind.Fixed) ms = lat.ms;
  else if (lat?.kind === StressLatencyKind.Uniform) ms = Math.min(lat.min, lat.max) + rng() * Math.abs(lat.max - lat.min);
  else if (lat?.kind === StressLatencyKind.Lognormal) {
    const u1 = Math.max(rng(), 1e-12);
    const normal = Math.sqrt(-2 * Math.log(u1)) * Math.cos(2 * Math.PI * rng());
    ms = Math.exp(lat.mu + lat.sigma * normal);
  }
  return Math.round(Math.min(ms, STRESS_MAX_LATENCY_MS));
}

/** Plan the timed events of one model call. Pure: same step, seed and callIndex give the same plan. */
export function planStep(step: StressStep, opts: { seed: string | number; callIndex: number }): StressPlan {
  const rng = mulberry32(`${opts.seed}:${opts.callIndex}`);
  const faultFires = step.fault ? (step.fault.p === undefined ? true : rng() < step.fault.p) : false;
  const fault = faultFires ? step.fault : undefined;
  const latency = drawLatency(step, rng);
  const startMs = latency + (step.latency?.firstTokenMs ?? 0);
  const size = step.stream?.deltaChars ?? DEFAULT_DELTA_CHARS;
  const baseMs = fault?.kind === StressFaultKind.SlowDrip ? Math.max(step.stream?.deltaMs ?? DEFAULT_DELTA_MS, STRESS_SLOW_DRIP_MS) : (step.stream?.deltaMs ?? DEFAULT_DELTA_MS);
  const jitter = step.stream?.jitter ?? DEFAULT_JITTER;
  const events: StressPlan = [];
  let clock = startMs;
  let first = true;
  const push = (event: Omit<StressEvent, "afterMs">) => {
    if (!first) clock += Math.max(0, Math.round(baseMs * (1 + jitter * (2 * rng() - 1))));
    first = false;
    events.push({ afterMs: clock, ...event });
  };

  if (step.thinking && step.thinking.chars > 0) {
    const pieces = chunksOf(loremText(step.thinking.chars, rng), size);
    pieces.forEach((text, i) => {
      const last = i === pieces.length - 1;
      push({ kind: StressEventKind.ThinkingDelta, text, ...(last && step.thinking?.signature ? { signature: `sig_${stressHash(`${opts.seed}:${opts.callIndex}`).toString(16)}` } : {}) });
    });
  }
  const text = typeof step.text === "string" ? step.text : step.text ? loremText(step.text.chars, rng) : "";
  const textStart = events.length;
  for (const piece of chunksOf(text, size)) push({ kind: StressEventKind.TextDelta, text: piece });
  const textEnd = events.length;
  const toolRanges: Array<[number, number]> = [];
  (step.tools ?? []).forEach((tool, index) => {
    const from = events.length;
    push({ kind: StressEventKind.ToolCallStart, index, id: `call_${opts.callIndex}_${index}`, name: tool.name });
    let json = JSON.stringify(tool.input);
    if (fault?.kind === StressFaultKind.TruncatedArgs && index === 0) json = json.slice(0, Math.max(1, Math.floor(json.length / 2)));
    for (const piece of chunksOf(json, ARGS_PIECE_CHARS)) push({ kind: StressEventKind.ToolArgsDelta, index, text: piece });
    toolRanges.push([from, events.length]);
  });

  const hasTools = (step.tools?.length ?? 0) > 0;
  const finish: StressEvent = {
    afterMs: clock + 1,
    kind: StressEventKind.Finish,
    finishReason: fault?.kind === StressFaultKind.TruncatedArgs ? ChatFinishReason.Length : hasTools ? ChatFinishReason.ToolCalls : ChatFinishReason.Stop,
    usage: step.usage ?? { input: 100, output: Math.ceil((text.length + (step.thinking?.chars ?? 0)) / 4) },
  };

  if (fault && fault.kind !== StressFaultKind.SlowDrip && fault.kind !== StressFaultKind.TruncatedArgs) {
    const at = fault.at ?? StressFaultAt.BeforeFirstChunk;
    let cut = 0;
    if (at === StressFaultAt.MidText) cut = textEnd > textStart ? textStart + Math.floor((textEnd - textStart) / 2) : events.length;
    else if (at === StressFaultAt.MidToolArgs) {
      const range = toolRanges[0];
      cut = range ? range[0] + 1 + Math.floor((range[1] - range[0] - 1) / 2) : events.length;
    }
    const kept = events.slice(0, cut);
    const afterMs = kept.length > 0 ? kept[kept.length - 1]!.afterMs + 1 : latency;
    return [...kept, { afterMs, kind: StressEventKind.Fault, fault: fault.kind }];
  }
  events.push(finish);
  return events;
}
