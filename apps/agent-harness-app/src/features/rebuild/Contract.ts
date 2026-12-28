/** What the native shell offers for the rebuild: one call per native command (`src-tauri/src/rebuild.rs`). */
export type RebuildInfo = {
  /** False for an app that was not built from a checkout: the command is hidden. */
  readonly available: boolean;
  readonly root: string | null;
  readonly profiles: readonly string[];
  readonly lastProfile: string | null;
};

export type RebuildReply = { readonly status: string | null; readonly log: string };

export type NativeRebuild = {
  info(): Promise<RebuildInfo>;
  status(): Promise<RebuildReply>;
  /** `""` is the default profile. */
  start(profile: string): Promise<void>;
  /** The person's go for the swap. The runner waits for running agent turns to end; `force` stops them instead. */
  swap(force?: boolean): Promise<void>;
  cancel(): Promise<void>;
  /** Forget a finished run. */
  ack(): Promise<void>;
};
