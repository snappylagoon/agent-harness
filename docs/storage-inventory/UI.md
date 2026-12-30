# Storage & Cleanup in Settings

Open **Settings > Data > Storage & Cleanup** (`/settings?tab=storage`) as a host
operator. Choose **Refresh inventory** to request a bounded metadata observation.
Opening the tab, focusing the window, reconnecting and query invalidation do not
start scans. Explicit requests use `networkMode: "always"` so an offline browser
indicator cannot queue a scan for a later reconnect; transport failure offers Retry.
There is no polling, automatic retry, cleanup command, retention
editor or deletion control.

The tab uses `useClient()` and `client.getStorageInventory({ signal })`, returning
`StorageInventorySummary` from `@agent-harness/client-sdk`. The TanStack Query key
is `keys.storage.inventory` (`["storage", "inventory"]`), under the prefix
`keys.storage.all`. Query owns cancellation, deduplication and stale completions.
Leaving the tab aborts an in-flight read; repeated presses during a scan cannot
start overlapping reads. Refresh replaces the previous observation.

## Observations and limits

The [API contract](README.md#settings-api-contract) is authoritative. The SDK
convenience method delegates to `config.storageInventory({}, options)`;
`config.storage_inventory` is `GET /api/v1/harness/config/storage_inventory` with
strictly empty params. The UI sends only the cancellation signal, never root
paths, tenant ids, policy changes or raised limits. Authentication, `config:admin`,
current-host tenancy and host-operator authority are enforced by the host. The
Settings navigation also requires the existing operator check.

The aggregate response contains `mode: "preview"`, `generatedAtMs`,
`status: "complete" | "partial"`, `stopReason`, `limits`, `visitedEntries`,
`categories`, `issues`, `excludedAreas`, `totals` and optional `sources`. Its six category rows are
transient, cache, diagnostic, persistent, sensitive and unknown, in host order.
Each row shows observed file counts/logical bytes, eligible candidate counts/bytes,
protected counts and protection reasons, and keep/age-based/expired retention
counts. Optional `retentionDays` shows actual configured policy durations, including
fractional and zero days, only when supplied. Locale number formatting preserves
up to 21 significant digits so short supplied policies are not shown as zero.
An absent field means unavailable;
an empty array means no automatic age policy reported. Neither confers eligibility.
Null observed bytes are **Unavailable**, never converted to zero. Age ranges (`oldestAgeMs`, `newestAgeMs`) are in the contract but not displayed.

A partial scan always has an incomplete notice, no whole-root total, and the
reported stop reason and aggregated issues. All values remain observations of
visited files. Both the eligibility summary and category column explicitly say
"Eligible among observed files only". A zero eligible observation does not rule
out eligible files in unavailable or unscanned storage. Logical lengths are not
allocated disk usage; eligible bytes are
neither a reclaimable-space guarantee nor deletion authority. Excluded areas are
listed separately, and a zero-file observation does not claim that the device is
empty. File names, roots and raw error messages are not displayed.

The optional `sources` array uses the SDK's `StorageInventorySource` type. Its
six fixed IDs are rendered by name with coverage status, reason, observed file
count and logical bytes. Older hosts without source rows keep category observations
and show a source-coverage-unavailable notice; no rows are fabricated.

| Source | UI interpretation |
| --- | --- |
| Speech models | Host-approved cache observations; source status protected with keep_policy, persistent/keep |
| Host diagnostics and tool output | Unavailable when tenant isolation is unproven; null counts/bytes, no inferred scan |
| Session JSONL and checkpoint cache | Protected owner data, currently unavailable with tenant isolation because cross-tenant case-folded exclusive ownership cannot be proved; no scan, null counts/bytes |
| Provenance | Protected owner data, currently unavailable with tenant isolation for the same ownership-proof gap; no scan, null counts/bytes |

Source `partial` and `unavailable` states never display a byte total even if
an inconsistent response contains one. Other null values remain unavailable;
measured zeros remain zero. The current host reports all five shared sources
(diagnostics, tool output, JSONL, provenance and checkpoints) as unavailable;
only configured speech models can be measured. Session exclusions currently cover
all JSONL/provenance/checkpoint data. Missing configuration is reported as a reason,
not an empty
successful scan. Duration metadata can exist for an unavailable source's category
because it describes configured policy. Source availability and protection always
remain separate from retention durations and cleanup eligibility. The renderer
also preserves the optional contract's protected/measured-zero and partial-coverage
states for compatible hosts that can establish the necessary ownership proof;
the focused fixtures distinguish those cases from the current host response.
The configured current-host fixture has a protected speech source and five
unavailable tenant-isolation sources, yielding the host's aggregated excluded
issue count of five. These issue counts do not measure storage or imply expiry.

## Request lifecycle

`StorageInventoryState.ts` derives one presentation state from Query; it does not
own a second copy of the snapshot or request lifecycle.

| Current observation and event | Display |
| --- | --- |
| No observation / mount | Idle; explicit Refresh offered |
| No observation / refresh | Loading; Refresh disabled |
| First request fails | Inline alert; explicit Retry offered |
| Request succeeds | Timestamped snapshot; files may already have changed |
| Snapshot / refresh | Previous snapshot stays visible, marked potentially outdated |
| Refresh fails | Previous snapshot stays visible, marked stale; Retry offered |
| Retry succeeds | New snapshot replaces old snapshot |
| Leave during a request | Query cancels through the SDK signal; late result ignored |

## Localization, accessibility and verification handoff

Messages belong to `app.settings.storage.*` in the existing
`apps/agent-harness-app/src/locales/settings.messages.json`. Tab label, description,
buttons, statuses, category names, retention summaries and reasons use the existing
localization engine; counts use ICU plural/number formatting, and byte/time
formatting uses `useDisplayFormat`. Wire enum values stay unchanged. The table has
a caption and scoped headers; native buttons retain keyboard operation, request
status has a live region, errors have an alert, and the snapshot has `aria-busy`.
The table uses the existing horizontal overflow container.

Focused files for Astra:

- `tests/app/StorageInventoryState.test.ts`: request presentation combinations.
- `tests/app/StorageInventoryUi.test.tsx`: operator navigation, explicit refresh,
  loading, aggregate rendering, partial scans, retry, retained stale observations,
  cancellation/late results, unavailable configuration, locale change, sources,
  legacy fallback, fractional/zero configured durations and axe.
- `tests/app/StorageInventoryFixture.ts`: typed test observations only; no runtime
  demo inventory or filesystem access is added.

No tests, builds, typechecks, installs, network requests or live scans were run
in this implementation session.

Static inspection rechecked the documented API, SDK exports and protocol schema.
After Astra reported 69 missing Storage message-ID errors, scoped localization
generation was authorized. The repo-owned `Catalogs.ts compile` and `check`
workflow passed for 382 descriptors, including 82 Storage messages in the
extracted catalog, generated placeholder types, English and development pseudo
outputs. Existing catalog entries were preserved. The missing-ID cause is fixed;
Astra must rerun typecheck to confirm the full result. Its earlier report also
contained an unrelated `GoldenReport.test.ts` type error outside this UI scope.

Astra should run the scoped UI/state tests, localization source/catalog checks
and required golden app checks in its verification session. Actual desktop
geometry, expanded pseudo text, keyboard navigation and real authorized API
integration remain unverified. No desktop build success is claimed.

## Changed UI and test paths

| Path | Responsibility |
| --- | --- |
| `apps/agent-harness-app/src/features/settings/StorageInventoryTab.tsx` | SDK query, read-only rendering, notices and accessible controls |
| `apps/agent-harness-app/src/features/settings/StorageInventoryState.ts` | Derived presentation states |
| `apps/agent-harness-app/src/features/settings/StorageInventorySources.tsx` | Typed optional source coverage, protected owner data and unavailable/partial values |
| `apps/agent-harness-app/src/features/settings/SettingsNav.ts` | Operator-only Data tab |
| `apps/agent-harness-app/src/features/settings/SettingsTabs.tsx` | Built-in registration and localized navigation metadata |
| `apps/agent-harness-app/src/client/Query.ts` | Storage query key and prefix |
| `apps/agent-harness-app/src/locales/settings.messages.json` | Feature message source descriptors |
| `packages/i18n/catalogs/extracted.json`, `packages/i18n/src/generated/Types.ts`, `packages/i18n/src/generated/en.ts`, `packages/i18n/src/generated/en-XA.ts` | Repo-generated Storage message entries and placeholder types |
| `tests/app/StorageInventoryState.test.ts` | State combinations |
| `tests/app/StorageInventoryUi.test.tsx` | Focused behavior, locale and populated axe coverage |
| `tests/app/StorageInventoryFixture.ts` | Contract-typed test observations |
| `tests/app/AxeUi.tsx` | Existing whole-app axe route list includes the idle Storage tab |
| `docs/APP.md`, `docs/README.md`, `docs/storage-inventory/UI.md` | Usage, indexing, exact contract and verification handoff |
