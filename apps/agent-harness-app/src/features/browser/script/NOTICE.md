# Notice: the in-page browser driver script

This folder holds the TypeScript source of the script that runs inside a page for the in-page browser engine.

## Licences and provenance

- `Roles.ts` (implicit roles, accessible name and description) is a compact implementation written for this project from the public HTML-AAM and
  accname specifications. It is not a copy of Playwright's `roleUtils.ts`. Playwright (Copyright (c) Microsoft Corporation, Apache-2.0) is the reference
  for the approach only. Any later file that does fork Playwright's injected script code must keep its Apache-2.0 header, mark each change with a
  `// Modified:` comment and be listed here.
- `Primordials.ts` follows the technique of the project's own `src-tauri/src/browser/automation_dom.js` (captured prototype accessors, `Reflect.apply`).
- Code from axe-core (MPL-2.0) and from BrowserOS (AGPL-3.0) is not used, copied or adapted anywhere in this folder.
- The script adds no npm dependency; the only import is the constants of `@agent-harness/protocol/BrowserDriverCodes` (types excepted).
