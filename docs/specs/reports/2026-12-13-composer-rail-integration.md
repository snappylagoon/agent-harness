Status: Combined composer/provider reasoning and two-state rail implementation reviewed and verified on 2026-12-13.

# Composer and shell rail integration

## Reviewed inputs

| Change | Reviewed commit |
| --- | --- |
| Two-state shell rail | b22f856 |
| Provider identity and reasoning, including public browser entry | e4fecd2500981b21ffb11dbbdfecd3ce347f2b21 |
| README desktop command | 194fd95 |
| State machines, events, vertical slices and instruction evidence | 1ea446b |

The feature branches merged without conflicts. Coordinator review requested one
correction: new app imports into core source were replaced with the exact public
browser entry `@agent-harness/core/ModelSelection`. The shared implementation has
one owner; the browser entry's dependency closure is four pure modules, with no
generation schemas, clients, provider bindings or I/O. Core generation settings
re-export the existing effort vocabulary for compatibility.

## Behavior

- Provider filters group by serving provider: DeepSeek and OpenRouter. Creator metadata remains separate; OpenAI remains Luna's creator.
- Composer choices are Off, Low, Medium, High and xHigh. Luna preserves those native levels; DeepSeek maps them to disabled, low, high, high and max.
- Capability-driven adaptation runs before native validation and is reused for defaults and presentation. Mandatory, unknown and non-reasoning models do not invent Off/support; legacy minimal/max values remain accepted.
- OpenRouter reasoning details survive tool continuations. The [worker report](2026-12-13-composer-provider-reasoning.md) records bounded live calls and rendered selection/persistence evidence.
- Rail states are Collapsed (40px) and Expanded (160px). Outward input saturates at Expanded, inward input collapses, cancellation restores the pre-drag state and legacy widths normalize under the same storage key.
- The adjacent content sidebar retains its independent sizing and persistence.
- The README launch command and report-backed root implementation guidance remain intact.

## Coordinator checks

Checks ran in the isolated integrate-composer-rail worktree with per-step logs,
15-second progress, a five-minute per-command deadline and a two-minute
stale-output watchdog. No check went stale.

| Check | Result |
| --- | --- |
| bun install --frozen-lockfile | Passed |
| Root, core, host and app/scripts/app-tests typechecks | Passed |
| Core/converters/bindings/host reasoning, picker/rail logic and public surface | 2,054 passed across 99 files, 0 failed |
| Combined model selector/picker, rail/sidebar/hierarchy UI selection | 111 passed, 0 failed |
| Production app build | Passed |
| bun run test:guards | 44 passed, 0 failed |
| bun run docs:check | Passed, 58 documentation files |
| Diff whitespace and merge-conflict checks | Passed |

No live requests were repeated during coordinator integration: the worker's final
public-entry refactor preserved runtime mappings and its live evidence remains
applicable. The three-model catalogue and credential references are unchanged.
Existing React act and Vite configuration/bundle-size warnings remain. No full
test suite or native interaction suite is claimed.

The rail worker's quiet preview reached its stale-output watchdog after evidence
capture; its process and terminal were stopped and its port released. The
reasoning worker restarted an idle preview with health-progress logging. No
provider, test or build step went stale in final verification.
