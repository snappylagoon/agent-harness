# Plugin boundary checks

Run `bun run lint:plugins` from the engine root for the current checkout.
The checker scans local files, including untracked sources. The recorded
legacy diagnostics in `tests/guards/plugin-lint-baseline.json` are sorted
tuples of file, owner, rule, target and import form. Remove matching rows
as violations disappear. Additional and stale rows both fail verification.
The existing Sessions guard independently limits the Projects imports.

Run `bun run test:plugin-lint` for the regression suite, bundled Clock
behavior and an archive rebuild from the installed package. The golden
guards run the same suite. OfficialPluginRelease also runs source and manifest
checks before the build and validates inputs, output and runtime declarations.
Only run release builds on trusted code. Linting provides no runtime isolation.

Run `bun run build:plugin-lint` to produce the offline development tool in
`dist/plugin-lint`. Copy the release to the plugin's development environment
alongside its packaged SDK. For Clock, use `bun run setup:lint <release-dir>`
then `bun run check` after installing its own dependencies. Other repositories
can invoke the checker directly from their root.

```sh
bun vendor/plugin-lint/index.js plugin . --host-version 0.1.0 --sdk-version 0.1.0
```

The standalone command accepts no legacy baseline. The plugin SDK must be
a compatible peer. A local development copy may use
`file:./vendor/plugin-sdk`. Third-party runtime dependencies must be declared.
Host-owned services must be accessed through public SDK exports.
