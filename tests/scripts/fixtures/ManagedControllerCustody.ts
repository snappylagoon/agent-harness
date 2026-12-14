/** Fixed trusted fixture: run the actual baseline entry before measuring controller-only privileges. */
import { NativeManagedOwner } from "../../../scripts/selfedit/ManagedOwner";
import { readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
let stage="registration";
let measurement:unknown;
try {
await import("../../../scripts/selfedit/DesktopControllerEntry");
const record = JSON.parse(readFileSync(join(process.cwd(), "controller-custody.json"), "utf8"));
const owner = new NativeManagedOwner({ binary: record.binary, pipeName: record.pipeName, privateWorkingDirectory: process.cwd(), lease: record.lease, credential: async () => { throw new Error("fixture_has_no_resolver"); } });
const signal = AbortSignal.timeout(10000);
stage="sync_assert";owner.assertLeaseSync(record.lease);
stage="accounting";
const observation = await owner.observeController(record.controllerId, signal);
measurement=observation;
if (observation.kind !== "running" || observation.process.pid !== process.pid || observation.queryMembers !== 1 || observation.queryProcess.pid === process.pid) throw new Error("controller_accounting_invalid");
const members=Bun.spawnSync([record.accountingProbe,`Local\\self-edit-engine-controller-${record.lease.owner.pid}-${record.lease.owner.createdAt}-${record.controllerGeneration}`],{env:{},timeout:5000,windowsHide:true});
if(members.exitCode!==0)throw new Error("controller_member_diagnostic_unknown");
let staleRefused = false;
try { await owner.driverEndpoint(record.launchId, { ...record.birth, process: { ...record.birth.process, createdAt: String(BigInt(record.birth.process.createdAt) + 1n) } }, signal); } catch { staleRefused = true; }
if (!staleRefused) throw new Error("controller_stale_birth_accepted");
const endpoint = await owner.driverEndpoint(record.launchId, record.birth, signal);
stage="health";
const health = await fetch(`${endpoint.baseUrl}/healthz`, { headers: { authorization: `Bearer ${endpoint.token}` }, signal });
if (!health.ok) throw new Error("controller_private_health_refused");
writeFileSync(join(process.cwd(), "controller-custody-proof.json"), JSON.stringify({ synchronousFence: true, controller: observation.process, activeProcesses: observation.activeProcesses, queryMembers: observation.queryMembers, queryProcess: observation.queryProcess, members:members.stdout.toString(), dataFenceClear: observation.activeProcesses === 1 + observation.queryMembers, staleRefused, health: true }), { flag: "wx" });
} catch(error) {
 const message=error instanceof Error&&/^[a-z_]{1,100}$/.test(error.message)?error.message:"controller_fixture_unconfirmed";
 writeFileSync(join(process.cwd(),"controller-custody-proof.json"),JSON.stringify({error:message,stage,measurement}),{flag:"wx"});
 throw new Error("controller_fixture_unconfirmed");
}
