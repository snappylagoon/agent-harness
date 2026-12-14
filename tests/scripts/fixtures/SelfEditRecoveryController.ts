import { SelfEditPhase } from "@agent-harness/core";
import { readFileSync } from "node:fs";
import { runRecoveryController, type RecoveryFixture } from "../../support/SelfEditRecoverySupport";
const fixture = JSON.parse(readFileSync(process.argv[2]!, "utf8")) as RecoveryFixture;
const result = await runRecoveryController(fixture, true);
if (result.job.phase !== SelfEditPhase.Blocked) throw new Error("Actual first controller did not commit its retained candidate checkpoint");
console.log("initial-controller-closed");
