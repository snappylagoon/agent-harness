// Test preload (bunfig.toml `[test] preload`). It turns two strict lease modes on for every test file in the process.
// Nested: a unit that opens a second unit while its own flow holds the database lease throws `NestedLeaseError` at once,
// with both labels, instead of waiting for the lease (a hang of 15 s that ends in `LeaseTimeoutError`).
// External: external work (git, a model call, a network call) that starts while the lease is held throws
// `LeaseHeldAcrossExternalError` at once, instead of starving every other caller.
// A test that needs the normal mode passes `{ strict: false }` to its own `ConnectionTransactions`,
// or calls `setStrictExternalLease(false)`.
import { setStrictExternalLease } from "@agent-harness/core/LeaseGuard";
import { setStrictNestedLease } from "@agent-harness/storage/orm/mikro/Unit";

setStrictNestedLease(true);
setStrictExternalLease(true);
