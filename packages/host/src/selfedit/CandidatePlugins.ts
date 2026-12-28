import type { SelfEditCandidatePlugin, SelfEditCandidatePlugins } from "@agent-harness/sessions/selfedit/Process";

/** Plugin modules mounted inside an isolated self-edit child: the candidate store and the fake provider. */
export const SELF_EDIT_STORAGE_MODULE = "@agent-harness/plugin-storage/Storage";
export const SELF_EDIT_PROVIDER_MODULE = "@agent-harness/plugin-providers/Fake";

/** Candidate plugin rows injected into a self-edit child runtime for its isolated candidate storage. */
export const selfEditCandidatePlugins: SelfEditCandidatePlugins = (storagePath): readonly SelfEditCandidatePlugin[] => [
  { id: "storage", module: SELF_EDIT_STORAGE_MODULE, options: { url: `libsql:${storagePath}`, allowDowngrade: false } },
  { id: "fake", module: SELF_EDIT_PROVIDER_MODULE, options: {} },
];
