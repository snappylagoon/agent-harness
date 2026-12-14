/** Installed trusted-Bun-script bootstrap entry. Native custody owns process lifetime; EOF never releases resources. */
import { attachDesktopController, releaseDesktopBootstrap, verifyDesktopBootstrap } from "./DesktopController";
import { withTimeout } from "@agent-harness/core/Async";
import { writeFileSync } from "node:fs";
import { join } from "node:path";

const reader = Bun.stdin.stream().getReader(), decoder = new TextDecoder("utf-8", { fatal: true });
let pending = "";
async function frame(): Promise<unknown> {
  return withTimeout(25, async () => {
    while (!pending.includes("\n")) {
      const chunk = await reader.read();
      if (chunk.done) throw new Error("desktop_registration_ended");
      pending += decoder.decode(chunk.value, { stream: true });
      if (Buffer.byteLength(pending) > 65536) throw new Error("desktop_registration_too_large");
    }
    const end = pending.indexOf("\n"), line = pending.slice(0, end); pending = pending.slice(end + 1);
    return JSON.parse(line);
  }, () => new Error("desktop_registration_deadline"));
}
try {
  const attached = await attachDesktopController(await frame(), AbortSignal.timeout(20000));
  const identity = attached.process, resource = attached.record.resource;
  console.log(`READY ${identity.pid} ${identity.createdAt} ${resource.sourceGeneration} ${resource.generation}`);
  const bootstrapped = await verifyDesktopBootstrap(attached, await frame(), AbortSignal.timeout(20000));
  console.log(`BOOTSTRAPPED ${identity.pid} ${identity.createdAt} ${resource.sourceGeneration} ${resource.generation}`);
  // The actual desktop must rebind before bootstrap admission opens. This is separate from any self-edit job completion.
  await attached.owner.waitDesktopAck(bootstrapped.offer, AbortSignal.timeout(30000));
  await releaseDesktopBootstrap(attached.owner, bootstrapped, AbortSignal.timeout(10000));
  console.log("BOOTSTRAP_RELEASED");
  // This baseline launcher has no job effects. The native controller Job Object is its sole lifetime owner.
  // A persistent handle is required after stdin EOF; it neither polls jobs nor grants promotion authority.
  setInterval(() => {}, 60000);
} catch (error) {
  const code = error instanceof Error && /^[a-z_]{1,80}$/.test(error.message) ? error.message : "bootstrap_unconfirmed";
  try { writeFileSync(join(process.cwd(), `desktop-controller-${process.pid}.refusal.json`), JSON.stringify({ event: "desktop_controller_refused", code }), { flag: "wx", mode: 0o600 }); } catch { /* Diagnostics never change custody. */ }
  console.error("desktop_controller_refused"); process.exitCode = 1;
  await reader.cancel().catch(() => undefined);
  process.exit(1);
} finally { reader.releaseLock(); }
