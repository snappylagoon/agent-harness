import { describe, expect, test } from "bun:test";

import { ratchetProblems } from "./Ratchet";
import { findHits, scanProduction, type Rule } from "./StateMachine";

// The state machine guards (docs/specs/investigations/STATE_MACHINE_REVIEW.md, "Guards worth adding"), each a ratchet: the
// hits that exist today are recorded in `ratchet-exceptions.json` under `sm:<rule>` (file to count) and may only shrink.
// A new hit is a new hand-made state machine. Fix it the `StateMachine` way: one `as const` enum plus a discriminated union,
// one step function, an exhaustive `switch` ending in `assertNever` (`ignoreUnknown` where an unknown future wire value is
// skipped on purpose). When a site is fixed, lower its count in the JSON in the same change.
//
// The rules (tests/guards/StateMachine.ts):
//   lifecycleFlags   two or more lifecycle-named booleans (started, closed, disposed, watching, loading...) in one type,
//                    interface, class, zod object, or `let` flags of one function
//   statusNullable   a type with a `status`, `state`, `outcome` or `phase` member and two or more `| null` members
//   loadingFailed    a `loading` boolean beside a `failed` or `error` member in one type
//   unclosedSwitch   a `switch` on `.kind`, `.ctl`, `.reason`, `.status`, `.state`, `.phase`, `.outcome` or `.type`, in a void
//                    function or a loop, with no `default` that calls `assertNever` or `ignoreUnknown`
//   nullableUseState a component with three or more nullable `useState` (independent dialog slots)

const RECORDED: readonly Rule[] = ["lifecycleFlags", "statusNullable", "loadingFailed", "unclosedSwitch", "nullableUseState"];

describe("state machine guards only shrink", () => {
  test.each(RECORDED)("%s: the recorded exceptions only shrink", (rule) => {
    expect(ratchetProblems(`sm:${rule}`, scanProduction()[rule])).toEqual([]);
  }, 30_000);
});

const rulesOf = (code: string, file = "Sample.ts"): Rule[] => findHits(file, code).map((hit) => hit.rule);

describe("state machine guards: the rules themselves", () => {
  const cases: readonly (readonly [label: string, code: string, rules: readonly Rule[]])[] = [
    ["two lifecycle booleans in a type", "type S = { started: boolean; stopped: boolean };", ["lifecycleFlags"]],
    ["lifecycle booleans in a class", "class C { private started = false; private disposed = false; }", ["lifecycleFlags"]],
    ["lifecycle booleans in a zod object", "const s = z.object({ open: z.boolean(), done: z.boolean() });", ["lifecycleFlags"]],
    ["let flags of one function", "function f() { let started = false; let closed = false; }", ["lifecycleFlags"]],
    ["one lifecycle boolean is fine", "type S = { started: boolean; name: string };", []],
    ["a lifecycle word that is not a boolean is fine", "type S = { done: string; closed: number };", []],
    ["let flags of two functions are fine", "function f() { let started = false; } function g() { let closed = false; }", []],
    ["a status beside two nullable members", "type T = { status: string; error: string | null; endedAt: number | null };", ["statusNullable"]],
    ["optional members are not nullable", "type T = { status: string; error?: string; endedAt?: number };", []],
    ["no status member is fine", "type T = { error: string | null; endedAt: number | null };", []],
    ["loading beside failed", "type T = { loading: boolean; failed: boolean };", ["lifecycleFlags", "loadingFailed"]],
    ["loading beside an error value", "type T = { loading: boolean; error: Error | null };", ["loadingFailed"]],
    ["loading alone is fine", "type T = { loading: boolean; rows: string[] };", []],
    ["a void function switching on kind without a never default", "function f(e: E): void { switch (e.kind) { case 'a': break; } }", ["unclosedSwitch"]],
    ["a loop switching on kind with an empty default", "function f(es: E[]) { for (const e of es) { switch (e.kind) { case 'a': break; default: break; } } }", ["unclosedSwitch"]],
    ["a never default closes the switch", "function f(e: E): void { switch (e.kind) { case 'a': break; default: assertNever(e); } }", []],
    ["ignoreUnknown closes the switch", "function f(e: E): void { switch (e.kind) { case 'a': break; default: ignoreUnknown(e); } }", []],
    ["a function that returns a value is held by tsc", "function f(e: E): string { switch (e.kind) { case 'a': return 'a'; } }", []],
    ["another subject is not scanned", "function f(e: E): void { switch (e.name) { case 'a': break; } }", []],
    ["three nullable useState", "function C() { const [a] = useState<string | null>(null); const [b] = useState<X | null>(null); const [c] = useState(null); }", ["nullableUseState"]],
    ["two nullable useState are fine", "function C() { const [a] = useState<string | null>(null); const [b] = useState<X | null>(null); const [c] = useState(0); }", []],
  ];

  test.each(cases)("%s", (_label, code, rules) => {
    expect(rulesOf(code)).toEqual([...rules]);
  });

  test("a .tsx file is parsed as JSX", () => {
    expect(rulesOf("function C() { const a = useState<X | null>(null); const b = useState<Y | null>(null); const c = useState<Z | null>(null); return <div />; }", "Sample.tsx")).toEqual(["nullableUseState"]);
  });
});
