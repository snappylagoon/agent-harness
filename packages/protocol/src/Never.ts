/**
 * The one home of `assertNever` (re-exported by `@agent-harness/core` and by the client SDK, which the app imports): the default
 * arm of an exhaustive `switch` over an enum or a discriminated union. It type-checks only when every case was handled, and
 * throws (with the value it met) if a value outside the type ever arrives.
 */
export function assertNever(value: never, what = "value"): never {
  throw new Error(`unhandled ${what}: ${JSON.stringify(value)}`);
}

/**
 * The default arm of a `switch` that deliberately ignores a value it does not know: a wire-tolerant reader, where a newer
 * server may send a kind this client predates. Use it instead of an empty `default:` so the choice is visible and greppable;
 * use `assertNever` when an unknown value is a bug.
 */
export function ignoreUnknown(_value: never): void {
  // intentionally nothing: an unknown future wire value is skipped
}
