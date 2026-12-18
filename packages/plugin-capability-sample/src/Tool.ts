import { SampleIds } from "./Names";

export const SAMPLE_TOOL_DESCRIPTION = "Store one short note for this session and answer its record id.";

/** The record the tool stores. */
export interface SampleNoteRecord {
  readonly text: string;
  readonly scrubbed: boolean;
}

/** The minimal store the tool needs. The plugin adapts a `ctx.data` collection to it. */
export interface SampleNoteStore {
  put(record: SampleNoteRecord): Promise<{ readonly id: string }> | { readonly id: string };
}

export type SampleToolResult = { readonly ok: true; readonly id: string } | { readonly ok: false; readonly error: string };

/** The tool spec: name, description, input shape and access. */
export const sampleToolSpec = {
  name: SampleIds.Tool,
  description: SAMPLE_TOOL_DESCRIPTION,
  input: { type: "object", required: ["text"], properties: { text: { type: "string" } } },
  access: "write",
} as const;

/** Validates the input and stores one record. Never throws: a bad input or a store failure is an error result. */
export async function runSampleTool(input: unknown, store: SampleNoteStore): Promise<SampleToolResult> {
  const text = typeof input === "object" && input !== null ? (input as { text?: unknown }).text : undefined;
  if (typeof text !== "string" || text.trim() === "") {
    return { ok: false, error: "text must be a non-empty string" };
  }
  try {
    const stored = await store.put({ text, scrubbed: false });
    return { ok: true, id: stored.id };
  } catch {
    return { ok: false, error: "the note could not be stored" };
  }
}

/** The rows `tools.list` shows before any turn runs. Pure. */
export function sampleToolRows() {
  return [{ name: SampleIds.Tool, description: SAMPLE_TOOL_DESCRIPTION, access: "write", skill: null }] as const;
}
