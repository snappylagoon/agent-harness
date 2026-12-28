# Releasing

There is no registry and no build. A consumer imports the TypeScript source of this repository (docs/PACKAGES.md), so a release is a
**git tag**, and a consumer without a registry pins a tag or a commit SHA, never a branch.

## Tags

- Tags are `v0.x.y` while the exported surface may still move: `x` for a change that can break a consumer, `y` for everything else.
- Tag the commit that passed CI (`bunx tsc --noEmit -p .` and `bun test`) on `main`: `git tag -a v0.2.0 -m "..."`, then `git push origin v0.2.0`.
- The whole repository is one version: every workspace package across `packages/`, `apps/`, `sdks/`, `plugins/` and `tooling/` is released together.

## What breaks a consumer

Any change to one of these needs the `x` bump and an entry under Changed or Removed in CHANGELOG.md:

- a workspace package's entry paths (the `exports` of its `package.json`), and the names and signatures exported through them;
- wire names: tool names, tool arguments and enum values on the wire, event names, the plugin and registry ids a plugins file uses, the
  config keys and env vars (`AGENT_HARNESS_*`) and the shape of the model files and the plugins file;
- table and column names (the schema, docs/STORAGE.md): a consumer's database has the old ones.

A change that adds a new export, a new optional setting or a new table is not breaking; it still needs an entry, under Added.

## The changelog

A change to an exported surface is not complete without its entry in CHANGELOG.md, in the same commit, under Unreleased and in one of
Added, Changed, Removed or Fixed. Say what a consumer must do (the new name, the removed one). At release, rename Unreleased to the tag
and its date and open a new empty Unreleased.

## Taking an update in a consumer repo

1. Read the CHANGELOG.md entries between the tag you run and the one you want; act on every Changed and Removed.
2. Update the checkout the consumer points at to the new tag: `git -C <checkout> fetch --tags && git -C <checkout> checkout v0.x.y`,
   then `bun install` in the checkout.
3. Re-run the consumer's `bun install` (regenerate its manifest with `bun run consumer:init` if it was made by it) and its `tsc`.
   A removed or renamed export shows up as a type error; a renamed table needs a migration of the consumer's own data.
4. Run the consumer's tests, and record the tag (or SHA) you now pin.
