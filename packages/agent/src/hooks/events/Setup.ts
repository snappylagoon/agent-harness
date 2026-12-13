import { z } from "zod";

import { HookCapability, HookGroup, HookStatus } from "../Descriptor";
import type { HookEventDescriptor } from "../Descriptor";
import { HookEvent } from "../Names";
import { hookPayload } from "../Payload";

/**
 * The host is set up. Outside any session and turn (`session_id`, `turn_id` and `seq` are null); the tenant is the host's.
 *
 * Emitted by the host through its own dispatcher (the `hooks` option), twice at most per host: `phase: created` at the end of
 * `createHost` (the seams are mounted, nothing runs yet), and `phase: started` at the first successful `start()` (the loops
 * are running, `loops` names them). A second `start()` emits nothing. Names only: never an option or a credential.
 */
export const SetupPayloadSchema = hookPayload(HookEvent.Setup, {
  phase: z.enum(["created", "started"]),
  /** The storage kind (`mikro-libsql`, ...). */
  storage: z.string().min(1),
  /** The seams a plugin provides, by key. */
  seams: z.array(z.string()),
  /** Whether an embedding model is mounted. */
  embedding: z.boolean(),
  /** The loops running, by name (empty at `created`). */
  loops: z.array(z.string()),
});
export type SetupPayload = z.infer<typeof SetupPayloadSchema>;

export const Setup = {
  name: HookEvent.Setup,
  group: HookGroup.Session,
  capability: HookCapability.Observe,
  status: HookStatus.Emitted,
  source: { kinds: [], place: "host: the end of createHost (created) and the first start() (started)" },
  matcherField: null,
  modifies: { input: null, output: null },
  schema: SetupPayloadSchema,
} as const satisfies HookEventDescriptor;
