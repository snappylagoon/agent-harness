import { SampleIds } from "./Names";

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
        hits: { type: "number" },
      },
    },
    api: "none",
    limits: { max_rows: 100 },
  } as const;
}
