import type { EvalCase } from "../Types";
import { CONCURRENCY_CASES } from "./Concurrency";
import { CORRECTNESS_CASES } from "./Correctness";
import { PRE_EXISTING_CASES } from "./PreExisting";
import { REMOVED_BEHAVIOR_CASES } from "./RemovedBehavior";
import { SECURITY_CASES } from "./Security";

export const CASES: readonly EvalCase[] = [...CORRECTNESS_CASES, ...SECURITY_CASES, ...CONCURRENCY_CASES, ...REMOVED_BEHAVIOR_CASES, ...PRE_EXISTING_CASES];
