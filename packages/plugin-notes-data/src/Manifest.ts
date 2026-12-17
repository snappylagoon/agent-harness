/** Options of the plugin `notes-data`: plain data only (docs/BUNDLE_CONTRACT.md). */
export interface INotesOptions {
  /** The embedding model for the vector over the body. */
  readonly model?: string;
  /** The vector size the model answers. */
  readonly dimension?: number;
}

export const NOTES_PLUGIN = "notes-data";
export const NOTES_COLLECTION = "notes";
export const NOTES_DEFAULT_MODEL = "openai/text-embedding-3-small";
export const NOTES_DEFAULT_DIMENSION = 1536;

/** The manifest of the collection `notes`, pure: tests and the live proof script import it. */
export function notesManifest(options: INotesOptions = {}) {
  return {
    name: NOTES_COLLECTION,
    tier: "document",
    scopes: ["user", "project"],
    schema_version: 1,
    schema: {
      type: "object",
      required: ["title"],
      properties: {
        title: { type: "string" },
        body: { type: "string" },
        attachment: { type: "object", description: "a file ref, optional" },
      },
    },
    fields: {
      title: { type: "text", index: true },
      body: { type: "text" },
      attachment: { type: "file" },
      body_vector: { type: "vector" },
    },
    vector: {
      field: "body_vector",
      from: "body",
      model: options.model ?? NOTES_DEFAULT_MODEL,
      dimension: options.dimension ?? NOTES_DEFAULT_DIMENSION,
      metric: "cosine",
    },
    file: { max_size: 5 * 1024 * 1024, mime_types: ["image/png", "image/jpeg", "application/pdf", "text/plain"], multiple: false, private: true },
    api: "read_write",
  } as const;
}
