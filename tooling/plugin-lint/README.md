# Plugin boundary checks

`@agent-harness/plugin-lint` checks the boundary between the engine workspace
(every workspace root: `packages/`, `apps/`, `sdks/`, `plugins/`, `tooling/`) and the plugins. It reads source and manifests; it
never executes plugin code. Linting provides no runtime isolation.

## Engine checkout

Run `bun run lint:plugins` from the engine root. The script runs
`bun tooling/plugin-lint/src/Cli.ts engine .`. Engine mode:

- scans every package and app in the declared workspace roots (`packages/`,
  `apps/`, `sdks/`, `plugins/`, `tooling/`; local files, including untracked
  sources; `node_modules` and generated output directories are skipped);
- rejects plugin imports from engine libraries, including the SDK
  (`engine-library-imports-plugin`);
- in the approved composition roots (`packages/host`,
  `apps/agent-harness-app`, `apps/agent-harness-cli`, `apps/agent-harness-api`)
  requires every plugin import to be a declared dependency reached through a
  public entry (`engine-composition-undeclared-plugin`,
  `engine-composition-private-plugin`);
- runs the standalone plugin and manifest checks on every in-tree plugin and
  reports them with repo-relative paths.

### Legacy baseline

Engine mode compares its diagnostics with
`tests/guards/plugin-lint-baseline.json`. The current baseline is empty
(`[]`): no legacy diagnostics are allowed, and every engine, plugin or manifest
violation fails the run.

The historical initial baseline had 915 rows before the legacy violations were
removed. Those rows are history, not current allowances:

| Side | Historical rows | Rules |
| --- | --- | --- |
| engine | 55 | `engine-library-imports-plugin` 13, `engine-composition-undeclared-plugin` 42 |
| plugin | 860 | `plugin-import-outside-root` 664, `workspace-protocol` 116, `plugin-config-escape` 33, `plugin-repo-only-export` 32, `plugin-import-self` 13, `manifest-invalid` 1, `cordis-dependency` 1 |

`engine-composition-private-plugin` has no baseline rows, so it is enforced at
zero from the start.

The file is a sorted JSON array of `[file, owner, rule, specifier, form]`
tuples. The line number is not part of a tuple, so moving a line is harmless;
changing the import form is not. Repeated tuples keep their multiplicity: the
same file importing the same target under the same rule and form several times
has one row per occurrence.

The baseline only shrinks. As a violation disappears, delete its matching row.
Verification fails on both sides of the ratchet:

- an additional diagnostic with no remaining baseline row fails with its
  formatted location;
- a baseline row the scan no longer produces fails with
  `Remove N stale allowance(s) for ...`.

`bun run lint:plugins` prints the errors and exits non-zero in either case.
Never add rows; remove rows as the violations are fixed.

## Regression suite

Run `bun run test:plugin-lint`. It runs four guard files:

- `tests/guards/EngineLint.test.ts` — role model, engine classification and the
  checkout baseline ratchet;
- `tests/guards/PluginLintPolicy.test.ts` — plugin import, compiler setting,
  export and vendored SDK policy;
- `tests/guards/PluginLintFixtures.test.ts` — scanner, plugin and manifest
  fixtures;
- `tests/guards/LintManifest.test.ts` — manifest policy and diagnostic
  contract.

## Standalone plugin check

Build the bundled checker with `bun run build:plugin-lint`. It bundles
`tooling/plugin-lint/src/Cli.ts` to `dist/plugin-lint/index.js`, with a
`package.json` whose `bin` points at it. Copy the bundle to the plugin's
development environment alongside its packaged SDK and invoke it from the
plugin root:

```sh
bun <path-to-plugin-lint>/index.js plugin . --host-version 0.1.0 --sdk-version 0.1.0
```

Plugin mode accepts no legacy baseline. It checks the plugin's source imports
and self-containment, `package.json` exports, tsconfig, vendored SDK artifact
and the `plugin.json`/package manifest policy. The plugin declares
`@agent-harness/plugin-sdk` as a semver-compatible `peerDependency` (never a
runtime dependency), and may link a local development copy in `devDependencies`
as `file:./vendor/plugin-sdk` staged inside the plugin root. Third-party
runtime dependencies must be declared. Host-owned services are reached only
through public SDK exports; the SDK is the only approved public contract today.
