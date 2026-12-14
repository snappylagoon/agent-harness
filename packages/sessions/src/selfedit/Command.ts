import { createHash } from "node:crypto";
import type { SelfEditCommandScope } from "@agent-harness/core";

/** One digest owner for an exact immutable command scope; no environment values enter the digest. */
export function selfEditCommandDigest(command: SelfEditCommandScope): string {
  return createHash("sha256").update(JSON.stringify({ purpose: command.purpose, argv: command.argv, timeoutMs: command.timeoutMs })).digest("hex");
}
