
import { MikroUnit } from "../../packages/storage/src/orm/mikro/Unit";
import { getTranscript, listTimelines } from "../../packages/sessions/src/services/SessionReads";
import { loadSession } from "../../packages/sessions/src/services/Support";
import { measureSessionContext } from "../../packages/sessions/src/services/SessionContext";
import { listDelegates } from "../../packages/sessions/src/services/SessionSubAgents";
import { SessionAction } from "../../packages/sessions/src/Access";
import { ScriptedGenerator, answer, ann } from "../../tests/sessions/SubAgentSupport";
import { freshEnv } from "../../tests/sessions/ServicesCSupport";
import { seedLongSession } from "../../tests/support/LongSession";

const [turns = 300, calls = 3, outputBytes = 2000] = process.argv.slice(2).map(Number);

let operations = 0;
const original = MikroUnit.prototype.use;
MikroUnit.prototype.use = function (this: MikroUnit, work: never) {
  operations += 1;
  return original.call(this, work);
} as typeof original;

const world = await freshEnv(new ScriptedGenerator(answer("x")));
console.log(`seeding ${turns} turns x ${calls} calls x ${outputBytes} bytes ...`);
await seedLongSession(world.uow, world.session, world.timeline, { turns, calls, outputBytes });
await world.uow.commit();

async function measure(label: string, run: () => Promise<unknown>): Promise<void> {
  await run();
  operations = 0;
  const started = performance.now();
  const out = await run();
  const ms = performance.now() - started;
  const bytes = JSON.stringify(out).length;
  console.log(`${label.padEnd(34)} ${ms.toFixed(1).padStart(8)} ms  ${String(operations).padStart(5)} ops  ${(bytes / 1024).toFixed(0).padStart(7)} KiB`);
}

await measure("loadSession", () => loadSession(world.env, world.session.id, ann, { action: SessionAction.View }));
await measure("listTimelines", () => listTimelines(world.env, { caller: ann, sessionId: world.session.id }));
await measure("transcript first page (limit 20)", () => getTranscript(world.env, { caller: ann, sessionId: world.session.id }));
await measure("transcript page (limit 200)", () => getTranscript(world.env, { caller: ann, sessionId: world.session.id, limit: 200 }));
await measure("transcript tail (afterDepth)", () => getTranscript(world.env, { caller: ann, sessionId: world.session.id, afterDepth: turns - 20, limit: 20 }));
await measure("transcript newest 30 (opening)", () => getTranscript(world.env, { caller: ann, sessionId: world.session.id, newestFirst: true, limit: 30 }));
await measure("transcript all (was: opening)", async () => [await getTranscript(world.env, { caller: ann, sessionId: world.session.id, limit: 200 }), await getTranscript(world.env, { caller: ann, sessionId: world.session.id, afterDepth: 200, limit: 200 })]);
await measure("context.measure", () => measureSessionContext(world.env, { caller: ann, sessionId: world.session.id }));
await measure("subagents", () => listDelegates(world.env, { caller: ann, sessionId: world.session.id }));
process.exit(0);
