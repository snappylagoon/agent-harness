/**
 * The catalogue: labs make models, providers serve them, and one `provider:model` address names one.
 *
 * Nothing about a model is hardcoded in a binding. A lab makes a model and publishes its default settings; a provider
 * offers it under its own identifier and overrides what it serves differently. `resolve()` merges the three by one
 * rule, and the client checks every call against the result. Persistence is not here: `IAiCatalogue` is the port a
 * registry implements, and `InMemoryCatalogue` is the implementation built from values.
 *
 * This file only re-exports: cards and offerings are in `Cards`, resolution and pricing in `Resolve`, the port and
 * address lookup in `Lookup`, the in-memory implementation in `InMemory`.
 */

export * from "./Cards";
export * from "./Resolve";
export * from "./Lookup";
export * from "./InMemory";
export * from "./Route";
