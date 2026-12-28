import type { IAiRedactor } from "@agent-harness/agent";
import type { IKernel } from "@agent-harness/kernel";
import type { HostSecrets } from "./HostSecrets";

export function secretsToolRedactor(root: IKernel["root"], secrets: HostSecrets): IAiRedactor {
  const MARK = "[secret:";
  const marks = (text: string): number => text.split(MARK).length - 1;
  return {
    async redact(text) {
      const scrubbed = secrets.redactor(root)?.scrub(text) ?? text;
      const found = marks(scrubbed) - marks(text);
      const findings: Record<string, number> = found > 0 ? { secret: found } : {};
      return { text: scrubbed, findings };
    },
  };
}
