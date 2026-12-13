/**
 * Hooks: the catalogue of the 33 events (`Names`, `Descriptor`, `Registry`, one file per event in `events/`), the decision a
 * gate returns (`Decision`), the dispatcher that runs hooks (`Dispatcher`), what a turn calls to fire an event (`TurnHooks`) and
 * the bridge from the loop's events (`Bridge`). Builds on `events` and nothing above it. `docs/HOOKS.md` is the page.
 */
export * from "./Bridge";
export * from "./Decision";
export * from "./Descriptor";
export * from "./Dispatcher";
export * from "./Names";
export * from "./Payload";
export * from "./Projections";
export * from "./Recorder";
export * from "./Registry";
export * from "./TurnHooks";
