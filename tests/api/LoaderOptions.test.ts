// What the plugin loader (the path of every module in the compiled app's map) does with the option values a plugin is given: a table, so a value that does not survive is known before a seam depends on it.
import { afterAll, expect, test } from "bun:test";
import { bootHarness, definePlugin } from "@agent-harness/kernel";

class Port { ping() { return 1; } }
const seen: Record<string, unknown> = {};
const probe = { default: definePlugin<Record<string, unknown>>({ name: "probe", apply: (_ctx, options) => { Object.assign(seen, options); } }) };
const given = { fn: () => 7, holder: { source: () => new Port() }, instance: new Port(), date: new Date(0), map: new Map([[1, 2]]), bytes: new Uint8Array([1]), signal: new AbortController().signal, emitter: new EventTarget(), plain: { a: [1, { b: 2 }] } };
const kernels: { dispose(): Promise<void> }[] = [];
afterAll(async () => { for (const k of kernels) { await k.dispose(); } });

test("a function and a function holder are kept; the rest is what the loader makes of it", async () => {
  kernels.push(await bootHarness({ plugins: [{ id: "probe", module: "probe", options: given }] as never, modules: { probe } }));
  expect(seen["fn"]).toBe(given.fn);
  expect((seen["holder"] as typeof given.holder).source()).toBeInstanceOf(Port);
  expect(seen["plain"]).toEqual(given.plain);
  const kept = { instance: typeof (seen["instance"] as Port | undefined)?.ping === "function", date: seen["date"] instanceof Date, map: seen["map"] instanceof Map, bytes: seen["bytes"] instanceof Uint8Array, signal: seen["signal"] instanceof AbortSignal, emitter: seen["emitter"] instanceof EventTarget };
  expect(kept).toEqual({ instance: false, date: false, map: false, bytes: false, signal: false, emitter: false });
}, 60000);
