import type { IAiRedactor } from "@agent-harness/agent";
import type { IKernel } from "@agent-harness/kernel";
import { liveRedactor } from "@agent-harness/plugin-secrets";

/**
 * The tool results of an agent the host builds, screened with the secrets redactor (read at each result, so a remount is followed):
 * a tool that echoes a resolved secret has it replaced by `[secret:<name>]` before the model reads it, and `tool.redacted` counts them.
 * What only LOOKS like a secret is the built-in hook `builtin:secret_scrub` (`BuiltinHooks.ts`), which runs next.
 */
export function secretsToolRedactor(root: IKernel["root"]): IAiRedactor {
  const MARK = "[secret:";
  const marks = (text: string): number => text.split(MARK).length - 1;
  return {
    async redact(text) {
      const scrubbed = liveRedactor(root)?.scrub(text) ?? text;
      const found = marks(scrubbed) - marks(text);
      const findings: Record<string, number> = found > 0 ? { secret: found } : {};
      return { text: scrubbed, findings };
    },
  };
}
