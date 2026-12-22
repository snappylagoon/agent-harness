/** The lifecycle of one change of the host-wide embedding model (`embedding.set`); the host owns the transitions. */
export const EmbeddingChangeState = {
  Idle: "idle",
  Probing: "probing",
  Switching: "switching",
  Requeueing: "requeueing",
  Applied: "applied",
  Failed: "failed",
} as const;
export type EmbeddingChangeState = (typeof EmbeddingChangeState)[keyof typeof EmbeddingChangeState];
export const EMBEDDING_CHANGE_STATES = Object.values(EmbeddingChangeState) as [EmbeddingChangeState, ...EmbeddingChangeState[]];

/** What `embedding.set` did: nothing to change, changed, or the caller must confirm the re-embedding first. */
export const EmbeddingSetStatus = {
  Unchanged: "unchanged",
  NeedsConfirm: "needs_confirm",
  Applied: "applied",
} as const;
export type EmbeddingSetStatus = (typeof EmbeddingSetStatus)[keyof typeof EmbeddingSetStatus];
export const EMBEDDING_SET_STATUSES = Object.values(EmbeddingSetStatus) as [EmbeddingSetStatus, ...EmbeddingSetStatus[]];

/** The value of `model` that means "search by words only". */
export const EMBEDDING_NONE = "none";

/** The most dimensions an indexed vector may have (the pgvector HNSW limit). */
export const EMBEDDING_MAX_DIMENSIONS = 2000;

/** The `data` of the `embedding.changed` event (the host adds `tenant`). */
export type EmbeddingChangedData = {
  readonly model: string;
  readonly dimensions: number | null;
  readonly state: EmbeddingChangeState;
};
