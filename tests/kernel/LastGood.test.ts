import { describe, expect, test } from "bun:test";

import { LastGoodPhase, LastGoodSet, lastGoodStep } from "@agent-harness/kernel";
import type { LastGoodRead, LastGoodState } from "@agent-harness/kernel";

type Refusal = { readonly message: string };
type State = LastGoodState<string, number, Refusal>;

const map = <T>(entries: Record<string, T>): ReadonlyMap<string, T> => new Map(Object.entries(entries));
const read = (good: Record<string, number>, refused: Record<string, string> = {}): LastGoodRead<string, number, Refusal> => ({
  good: map(good),
  refused: map(Object.fromEntries(Object.entries(refused).map(([key, message]) => [key, { message }]))),
});

const LOADING: State = { phase: LastGoodPhase.Loading };
const SERVING: State = { phase: LastGoodPhase.Serving, good: map({ a: 1 }) };
const REFUSING: State = { phase: LastGoodPhase.Refusing, good: map({ a: 1 }), refusals: map({ a: { message: "bad" } }) };

// (state, one read) -> the next phase and the good set
const TABLE: [string, State, LastGoodRead<string, number, Refusal>, LastGoodPhase, Record<string, number>][] = [
  ["loading + all good", LOADING, read({ a: 2, b: 1 }), LastGoodPhase.Serving, { a: 2, b: 1 }],
  ["loading + nothing", LOADING, read({}), LastGoodPhase.Serving, {}],
  ["loading + a refusal and no good: nothing to serve", LOADING, read({}, { a: "bad" }), LastGoodPhase.Refusing, {}],
  ["loading + one good, one refused", LOADING, read({ b: 1 }, { a: "bad" }), LastGoodPhase.Refusing, { b: 1 }],
  ["serving + all good, changed", SERVING, read({ a: 2, b: 1 }), LastGoodPhase.Serving, { a: 2, b: 1 }],
  ["serving + a key gone", SERVING, read({}), LastGoodPhase.Serving, {}],
  ["serving + the key refused: the last good stays", SERVING, read({}, { a: "bad" }), LastGoodPhase.Refusing, { a: 1 }],
  ["serving + another key refused, this one gone", SERVING, read({}, { c: "bad" }), LastGoodPhase.Refusing, {}],
  ["serving + one refused, one new good", SERVING, read({ b: 1 }, { a: "bad" }), LastGoodPhase.Refusing, { a: 1, b: 1 }],
  ["refusing + fixed", REFUSING, read({ a: 3 }), LastGoodPhase.Serving, { a: 3 }],
  ["refusing + refused again", REFUSING, read({}, { a: "worse" }), LastGoodPhase.Refusing, { a: 1 }],
  ["refusing + the refused file deleted", REFUSING, read({}), LastGoodPhase.Serving, {}],
];

describe("lastGoodStep: every state against the reads that can come", () => {
  test.each(TABLE)("%s", (_name, state, next, phase, good) => {
    const after = lastGoodStep(state, next);
    expect(after.phase).toBe(phase);
    expect(Object.fromEntries(after.phase === LastGoodPhase.Loading ? [] : after.good)).toEqual(good);
    expect(after.phase === LastGoodPhase.Refusing ? after.refusals.size : 0).toBe(next.refused.size);
  });

  test("a value that is the same version keeps the held object", () => {
    const held = { text: "x" };
    const after = lastGoodStep({ phase: LastGoodPhase.Serving, good: new Map([["k", held]]) } as LastGoodState<string, { text: string }, Refusal>, { good: new Map([["k", { text: "x" }]]), refused: new Map() }, (a, b) => a.text === b.text);
    expect(after.phase === LastGoodPhase.Serving && after.good.get("k")).toBe(held);
  });
});

describe("LastGoodSet announces a refusal once", () => {
  const make = (memory?: number) => {
    const told: string[] = [];
    const set = new LastGoodSet<string, number, Refusal>({ announce: (refusal, key) => void told.push(`${key}:${refusal.message}`), ...(memory === undefined ? {} : { memory }) });
    return { set, told };
  };
  const refusal = (message: string): ReadonlyMap<string, Refusal> => new Map([["a", { message }]]);

  test("the same refusal twice is told once; a different message is told again", () => {
    const { set, told } = make();
    set.apply(map({ a: 1 }));
    set.refuse(refusal("bad"));
    set.refuse(refusal("bad"));
    expect(told).toEqual(["a:bad"]);
    set.refuse(refusal("worse"));
    expect(told).toEqual(["a:bad", "a:worse"]);
  });

  test("fixed and then broken the same way is told again", () => {
    const { set, told } = make();
    set.refuse(refusal("bad"));
    set.apply(map({ a: 2 }));
    set.refuse(refusal("bad"));
    expect(told).toEqual(["a:bad", "a:bad"]);
    expect(set.good.get("a")).toBe(2);
  });

  test("a refused file that is deleted is forgotten; the same name broken later is told", () => {
    const { set, told } = make();
    set.refuse(refusal("bad"));
    set.read(read({}));
    set.refuse(refusal("bad"));
    expect(told.length).toBe(2);
  });

  test("the memory is bounded: the oldest refusal is forgotten first", () => {
    const { set, told } = make(2);
    set.read({ good: new Map(), refused: new Map(["a", "b", "c"].map((key) => [key, { message: "bad" }] as const)) });
    expect(told.length).toBe(3);
    set.read({ good: new Map(), refused: new Map(["a", "b", "c"].map((key) => [key, { message: "bad" }] as const)) });
    // more refusals at once than the memory holds: the forgotten ones are told again (the price of a bound)
    expect(told.length).toBeGreaterThan(3);
  });
});
