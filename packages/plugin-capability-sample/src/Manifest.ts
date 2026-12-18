import { SampleIds } from "./Names";

/** The manifest of the collection `sample-notes`: plain data, pure (tests and the live script import it). */
export function sampleNotesManifest() {
  return {
    name: SampleIds.Collection,
    tier: "document",
    scopes: ["session", "user"],
    schema_version: 1,
    schema: {
      type: "object",
      required: ["text", "scrubbed"],
      properties: {
        text: { type: "string" },
        scrubbed: { type: "boolean" },
        /** Only the counter record has it. */
        hits: { type: "number" },
      },
    },
    api: "none",
    limits: { max_rows: 100 },
  } as const;
}
