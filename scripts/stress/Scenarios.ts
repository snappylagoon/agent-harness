// The scenarios R1 to R13 of the stress runner (docs/STRESS.md, "Scenarios R1 to R13"; design 3.3). Pure data plus one mapping: a ladder step to the arguments of one run.
import { REPO_SIZE_LARGE, REPO_SIZE_SMALL } from "./Fixtures";
import { linearSteps } from "./Search";
import type { StressArgs } from "./Stress";

export const ScenarioId = {
  R1: "r1_sessions",
  R2: "r2_fanout",
  R3: "r3_spam",
  R4: "r4_queue_delete",
  R5: "r5_poll_storm",
  R6: "r6_questions",
  R7: "r7_transcripts",
  R8: "r8_sockets",
  R9: "r9_faults",
  R10: "r10_git",
  R11: "r11_soak",
  R12: "r12_ui",
  R13: "r13_orch",
} as const;
export type ScenarioId = (typeof ScenarioId)[keyof typeof ScenarioId];

/** One rung of a ladder. `n` is the number the breaking-point search moves (it may bisect between two rungs when `bisect` is true). */
export type ScenarioStep = { readonly n: number; readonly label: string };

export type Scenario = {
  readonly id: ScenarioId;
  /** The short name of the design table: `R1`. */
  readonly short: string;
  readonly title: string;
  /** What `n` counts, for the report and the docs. */
  readonly unit: string;
  /** The persona table of a step, as text for the docs. */
  readonly personas: string;
  readonly ladder: readonly ScenarioStep[];
  /** True when the search may try a value between two rungs. */
  readonly bisect: boolean;
  /** False: the scenario cannot run yet. `reason` says what is missing. It is listed in the report and never faked. */
  readonly available: boolean;
  readonly reason?: string;
  /** Parts of the design row that are not built, though the scenario runs. */
  readonly notBuilt: readonly string[];
  readonly args: (step: ScenarioStep, base: StressArgs) => StressArgs;
};

const rungs = (values: readonly number[], label: (n: number) => string): ScenarioStep[] => values.map((n) => ({ n, label: label(n) }));
const table = (rows: Readonly<Record<string, number>>): string =>
  Object.entries(rows)
    .filter(([, count]) => count > 0)
    .map(([name, count]) => `${name}=${count}`)
    .join(",");
/** The base arguments with no typist and the given persona table. `sessions` is the typist count. */
const withLoad = (base: StressArgs, sessions: number, personas: Readonly<Record<string, number>>, extra: Partial<StressArgs> = {}): StressArgs => ({ ...base, sessions, personas: table(personas) || undefined, ...extra });

/** The first soak rung: the breaking point of R1 (N sessions) the soak runs at half of. */
export const SOAK_DEFAULT_BREAKING_POINT = 16;
export const SOAK_FRACTION = 0.5;

/** The largest N of the R13 ladder (`stress:orch` runs 1 to 32 by default). */
export const ORCH_LADDER_MAX = 64;

const LADDER_128 = [1, 2, 4, 8, 16, 32, 64, 128] as const;

export const SCENARIOS: Readonly<Record<ScenarioId, Scenario>> = {
  [ScenarioId.R1]: {
    id: ScenarioId.R1,
    short: "R1",
    title: "Concurrent sessions",
    unit: "typist sessions",
    personas: "typist=N",
    ladder: rungs(LADDER_128, (n) => `N=${n}`),
    bisect: true,
    available: true,
    notBuilt: [],
    args: (step, base) => withLoad(base, step.n, {}),
  },
  [ScenarioId.R2]: {
    id: ScenarioId.R2,
    short: "R2",
    title: "Sub-agent fan-out",
    unit: "fanout leads",
    personas: "fanout=M",
    ladder: rungs([1, 4, 16, 32], (n) => `M=${n}`),
    bisect: false,
    available: true,
    notBuilt: ["F children per lead: the `fanout` script has a fixed child count", "the `deep_nest` script"],
    args: (step, base) => withLoad(base, 0, { fanout: step.n }),
  },
  [ScenarioId.R3]: {
    id: ScenarioId.R3,
    short: "R3",
    title: "Message spam",
    unit: "spammer sessions",
    personas: "spammer=S",
    ladder: rungs([1, 4, 16, 64], (n) => `S=${n}`),
    bisect: true,
    available: true,
    notBuilt: ["a burst of 20 messages and a 5 per second queue edit rate: the burst is the persona default (8)"],
    args: (step, base) => withLoad(base, 0, { spammer: step.n }),
  },
  [ScenarioId.R4]: {
    id: ScenarioId.R4,
    short: "R4",
    title: "Queue and delete spam",
    unit: "other typist sessions",
    personas: "typist=N,spammer=1,churner=1",
    ladder: rungs(LADDER_128, (n) => `N=${n}`),
    bisect: true,
    available: true,
    notBuilt: ["a delete with held children, a held question and an open approval in one session"],
    args: (step, base) => withLoad(base, step.n, { spammer: 1, churner: 1 }),
  },
  [ScenarioId.R5]: {
    id: ScenarioId.R5,
    short: "R5",
    title: "Poll storm",
    unit: "gitter projects",
    personas: "gitter=P,reader=2",
    ladder: rungs([4, 8, 16, 32, 64], (n) => `P=${n}`),
    bisect: true,
    available: true,
    notBuilt: [],
    args: (step, base) => withLoad(base, 0, { gitter: step.n, reader: 2 }, { repoFiles: REPO_SIZE_SMALL }),
  },
  [ScenarioId.R6]: {
    id: ScenarioId.R6,
    short: "R6",
    title: "Questions and approvals",
    unit: "answerer sessions",
    personas: "answerer=A,fanout=ceil(A/10)",
    ladder: rungs([5, 10, 25, 50], (n) => `A=${n}`),
    bisect: false,
    available: true,
    notBuilt: ["pending approvals (`approval_bash`): only held questions are raised"],
    args: (step, base) => withLoad(base, 0, { answerer: step.n, fanout: Math.ceil(step.n / 10) }),
  },
  [ScenarioId.R7]: {
    id: ScenarioId.R7,
    short: "R7",
    title: "Long transcripts",
    unit: "messages per seeded session",
    personas: "reader=4",
    ladder: rungs([1000, 2000, 5000, 10000], (n) => `${n} messages`),
    bisect: false,
    available: true,
    notBuilt: [],
    args: (step, base) => withLoad(base, 0, { reader: 4 }, { transcriptMessages: step.n, transcriptSessions: 4 }),
  },
  [ScenarioId.R8]: {
    id: ScenarioId.R8,
    short: "R8",
    title: "Sockets",
    unit: "tabber personas (each opens 3 to 30 streams per cycle)",
    personas: "tabber=T",
    ladder: rungs([50, 200, 1000], (n) => `T=${n}`),
    bisect: false,
    available: true,
    notBuilt: ["a fixed subscriber count: the streams of one tabber vary per cycle"],
    args: (step, base) => withLoad(base, 0, { tabber: step.n }),
  },
  [ScenarioId.R9]: {
    id: ScenarioId.R9,
    short: "R9",
    title: "Faults",
    unit: "fault probability percent",
    personas: "typist with a fault mix",
    ladder: rungs([5, 20, 50], (n) => `p=${n}%`),
    bisect: false,
    available: false,
    reason: "not built: the typist always sends the `chat` script and no persona option selects a fault mix, so the `faulty` script of the stress provider cannot be driven",
    notBuilt: ["a persona option that sends a script with a fault probability"],
    args: (_step, base) => withLoad(base, 1, {}),
  },
  [ScenarioId.R10]: {
    id: ScenarioId.R10,
    short: "R10",
    title: "Git heavy",
    unit: "files in the repo fixture",
    personas: "gitter=4",
    ladder: [
      { n: REPO_SIZE_SMALL, label: `${REPO_SIZE_SMALL} files` },
      { n: REPO_SIZE_LARGE, label: `${REPO_SIZE_LARGE} files` },
    ],
    bisect: false,
    available: true,
    notBuilt: ["a `tools_mix` script that runs git through the bash tool"],
    args: (step, base) => withLoad(base, 0, { gitter: 4 }, { repoFiles: step.n }),
  },
  [ScenarioId.R11]: {
    id: ScenarioId.R11,
    short: "R11",
    title: "Soak",
    unit: "breaking point of R1 (the soak runs at half of it)",
    personas: "typist=N/2,spammer=1,fanout=1,answerer=1,reader=1,tabber=1,gitter=1,churner=1",
    ladder: [{ n: SOAK_DEFAULT_BREAKING_POINT, label: `50% of N=${SOAK_DEFAULT_BREAKING_POINT}` }],
    bisect: false,
    available: true,
    notBuilt: [],
    args: (step, base) => withLoad(base, Math.max(1, Math.floor(step.n * SOAK_FRACTION)), { spammer: 1, fanout: 1, answerer: 1, reader: 1, tabber: 1, gitter: 1, churner: 1 }),
  },
  [ScenarioId.R12]: {
    id: ScenarioId.R12,
    short: "R12",
    title: "UI under load",
    unit: "browser pages",
    personas: "typist=16 and K UI pages",
    ladder: rungs([1, 4, 8], (n) => `K=${n}`),
    bisect: false,
    available: true,
    notBuilt: [],
    args: (step, base) => withLoad(base, 16, {}, { ui: step.n }),
  },
  [ScenarioId.R13]: {
    id: ScenarioId.R13,
    short: "R13",
    title: "Orchestrator with N sub-agents",
    unit: "sub-agents of one orchestrator",
    personas: "orch=1 (lead, N children),answerer=1",
    ladder: rungs(linearSteps(1, ORCH_LADDER_MAX), (n) => `N=${n}`),
    bisect: false,
    available: true,
    notBuilt: [],
    args: (step, base) => withLoad(base, 0, { orch: 1, answerer: 1 }, { children: step.n }),
  },
};

export const SCENARIO_IDS: readonly ScenarioId[] = Object.values(ScenarioId);
/** The scenarios `--scenario all` runs: the ramp scenarios. R11 is a soak (`stress:soak`); R13 has its own linear ramp (`stress:orch`). */
export const RAMP_SCENARIOS: readonly ScenarioId[] = SCENARIO_IDS.filter((id) => id !== ScenarioId.R11 && id !== ScenarioId.R13);
/** The scenarios of a default `stress:ramp`: R1 to R10. */
export const DEFAULT_RAMP_SCENARIOS: readonly ScenarioId[] = [ScenarioId.R1, ScenarioId.R2, ScenarioId.R3, ScenarioId.R4, ScenarioId.R5, ScenarioId.R6, ScenarioId.R7, ScenarioId.R8, ScenarioId.R9, ScenarioId.R10];

/** The rung of a ladder for `n`. A value between rungs is allowed only when the scenario bisects. */
export function stepFor(scenario: Scenario, n: number): ScenarioStep {
  const rung = scenario.ladder.find((step) => step.n === n);
  if (rung !== undefined) return rung;
  if (scenario.bisect) return { n, label: `${scenario.short} n=${n}` };
  throw new Error(`${scenario.short} has no step ${n}; steps: ${scenario.ladder.map((s) => s.n).join(", ")}`);
}

/** The arguments of one run of a ladder step. */
export function argsFor(id: ScenarioId, n: number, base: StressArgs): StressArgs {
  const scenario = SCENARIOS[id];
  return scenario.args(stepFor(scenario, n), base);
}

/** Finds a scenario by its short name (`R1`, case free) or its id. */
export function findScenario(text: string): Scenario | undefined {
  const key = text.trim().toLowerCase();
  return Object.values(SCENARIOS).find((s) => s.short.toLowerCase() === key || s.id === key);
}
