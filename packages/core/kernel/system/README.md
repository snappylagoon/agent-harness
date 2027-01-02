# Vendored plugin system

The kernel (`packages/core/kernel`) runs on this code. It is our copy: we change it here.

| Folder | Package | Copied from the npm release |
| --- | --- | --- |
| `cordis` | `@deepseek-ai/cordis` | 4.1.0 |
| `cordis-loader` | `@deepseek-ai/cordis-plugin-loader` | 1.1.0 |
| `cosmokit` | `@deepseek-ai/cosmokit` | 1.9.0 |

- Source: `vendor/` of <https://github.com/deepseek-ai/deepseek-harness>. Licence: MIT. Keep each `LICENSE` file.
- Only `src/`, `LICENSE` and `README.md` were copied. Each `package.json` now points at `src/`; there is no build step.
- The package names are the upstream names, so no import changed.
- Some files start with `// @ts-nocheck`. Remove the line from a file when it passes the repository's type check.
