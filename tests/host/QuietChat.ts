import { SessionConfigSchema } from "@agent-harness/sessions/records/Settings";
import { updateSessionTypeSettings } from "@agent-harness/sessions/services/SessionTypeSettings";
import { AiCallerSchema } from "@agent-harness/core/Caller";
import type { IHost } from "@agent-harness/host";

const operator = AiCallerSchema.parse({ id: "quiet-chat" });

export async function quietChat(host: IHost): Promise<void> {
  const config = SessionConfigSchema.parse({ operations: { title: { enabled: false }, memory: { enabled: false, operations: { recall: { enabled: false } } } } });
  await host.withEnv((env) => updateSessionTypeSettings(env, { caller: operator, code: "chat", config }));
}
