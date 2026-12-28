import { SampleIds } from "./Names";

export const SAMPLE_TOOL_DESCRIPTION = "Store one short note for this session and answer its record id.";

export interface SampleNoteRecord {
  readonly text: string;
  readonly scrubbed: boolean;
}

export interface SampleNoteStore {
  put(record: SampleNoteRecord): Promise<{ readonly id: string }> | { readonly id: string };
}

export type SampleToolResult = { readonly ok: true; readonly id: string } | { readonly ok: false; readonly error: string };

export const sampleToolSpec = {
  name: SampleIds.Tool,
  description: SAMPLE_TOOL_DESCRIPTION,
  input: { type: "object", required: ["text"], properties: { text: { type: "string" } } },
  access: "write",
} as const;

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

export function sampleToolRows() {
  return [{ name: SampleIds.Tool, description: SAMPLE_TOOL_DESCRIPTION, access: "write", skill: null }] as const;
}
