// Test preload (bunfig.toml `[test] preload`). It turns strict nested-lease mode on for every test file in the process.
// A unit that opens a second unit while its own flow holds the database lease then throws `NestedLeaseError` at once,
// with both labels, instead of waiting for the lease (a hang of 15 s that ends in `LeaseTimeoutError`).
// A test that needs the normal mode passes `{ strict: false }` to its own `ConnectionTransactions`.
import { setStrictNestedLease } from "@agent-harness/storage/orm/mikro/Unit";

setStrictNestedLease(true);
