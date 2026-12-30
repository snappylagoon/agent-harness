# Host storage inventory and cleanup preview

The host provides a bounded metadata inventory and retention preview. It never
reads file contents, removes files, calls existing sweepers, changes retention,
or writes settings. The Settings API exposes only path-free category summaries
through an authenticated read-only route (below). The Settings screen is owned by
the UI integration; no background scan is installed. The existing sweeper's
behavior is unchanged.

The Settings entry is `client.getStorageInventory(options?)`; see
[Settings API contract](#settings-api-contract) for the concrete wire and client
shapes. The raw backend inventory below is private filesystem metadata and is
never returned by the endpoint.

## Backend inventory contract

Import from the existing host subpaths; no package/index changes are needed:

```ts
import { inventoryStorage } from "@agent-harness/host/StorageInventory";
import {
  createStorageProducerRegistry,
  hostStorageProducers,
} from "@agent-harness/host/StorageProducers";

// Only a proven host-owned model cache, never a shared tenant data directory.
const producer = hostStorageProducers("speech_models").find(p => p.id === "speech_models")!;
const registry = createStorageProducerRegistry([{ ...producer, prefix: "" }]);
const result = await inventoryStorage({
  roots: [{ id: "speech_models", path: speechModelsDir }],
  registry,
  signal: requestSignal,
});
```

`StorageProducerRegistry.producers` exposes the validated immutable catalogue for
Settings. A producer declares its id, label, logical root id, relative directory,
classification, retention, and optional file depth/name prefix/suffix. Registration
is metadata, not permission to access a directory. Duplicate ids, overlapping
ownership, unsafe relative paths, and invalid retention are rejected. The initial
catalogue recognizes `tool-output/<session>/bash-*.txt` (transient; the existing
`TOOL_OUTPUT_KEEP_MS`, seven days) and `speech/models/**` (persistent; keep).
Other files, including unrecognized shapes within tool-output, are unknown and
protected. Database, logs, traces, downloads and plugin stores need explicit
producer declarations from their owners; none are inferred from extensions.

The result uses TypeScript camelCase fields and snake_case reason values. It is a
plain JSON-compatible object with:

| Field | Meaning |
| --- | --- |
| `mode` | Always `preview`; there is no delete command or authorization token. |
| `generatedAtMs` | One wall-clock timestamp for all age calculations. |
| `status` | `complete` or `partial`; any issue or early stop makes it partial. |
| `stopReason` | `entry_limit`, `time_limit`, `cancelled`, or null. |
| `limits`, `visitedEntries` | Applied caps and number of encountered children. |
| `files` | Root id and relative path, producer id or null, classification, logical bytes, modified time, age, retention and decision. |
| `issues` | Root id, relative path, reason, and optional exclusion explanation. No OS error text or absolute paths. |
| `totals` | Observed logical bytes, candidate bytes/files and protected file count. Observed bytes become null on unavailable size or integer overflow. |

Internal backend consumers can inspect candidate rows by `decision.kind === "candidate"`,
protected reasons beside retained rows, and issues plus a partial indicator whenever
`status === "partial"`. Candidate bytes describe only observed files, not a disk
space guarantee. A partial scan has no whole-root total. Hard-linked files are
omitted entirely before size, age, classification or counts can be aggregated;
they produce a `linked_path` issue and make the scan partial. Entry order is
filesystem order, not a stable paging cursor; a later refresh replaces the result.
All rows are observations, not a reusable deletion plan.

The Settings API resolves its approved root from trusted host configuration,
uses the existing authentication/authorization and scope rules, and passes the
request abort signal to the inventory. Further integrations must not accept
arbitrary root paths, producer declarations, wall-clock overrides or raised limits
from clients. Treat relative filenames as private filesystem metadata. Request
only a host-selected subset of root ids. The Settings API below exposes no root
selection at all. UI wiring belongs to its separate owner.

## Decisions and bounds

The scan has a single observation phase: scanning ends complete, or partial on a
limit, cancellation or issue. There is no mutation phase, durable state, retry
queue, event publication, or automatic follow-up. Refresh starts a new scan.

| Observation | Decision |
| --- | --- |
| No matching producer | Protected: `unknown_producer`. |
| Persistent or sensitive producer | Protected: `protected_classification`, regardless of age policy. |
| Keep retention | Protected: `keep_policy`. |
| Hard link or unverifiable link count | Omitted before metadata aggregation; partial with `linked_path`. |
| Invalid/future timestamp, invalid size, or candidate total overflow | Protected: `invalid_metadata`. |
| Valid disposable file strictly older than its age policy | Candidate: `retention_expired`. |
| At or within its retention boundary | Protected: `within_retention`. |

Age uses modification time, never access time; exactly seven days is retained.
Transient, cache and diagnostic classifications may become candidates only under
an explicit age policy. No directory becomes a candidate. Exclusions match an
exact relative path or descendants on a path-component boundary; an empty path
excludes a whole root. Excluded subtrees are not enumerated and have unknown size.

Hard caps are 32 roots, 128 producers, 128 exclusions, 10,000 child entries,
16 levels, 128 exact targets and 2,000 milliseconds. Inventory starts zero database
ownership queries: shared identity namespaces stay unavailable because the current
repository contract cannot prove case-folded exclusive ownership across every
tenant/page and cannot cancel underlying selection work. Repeated requests create
no unfinished database work. Callers may lower the three scan limits with
positive integers. Directory iteration streams entries; files and issues are
bounded by the entry/root limits. The monotonic budget is checked between
operations and before every returned result. A timer and abort listener also
return copied partial snapshots while asynchronous filesystem work is pending.
Native filesystem promises are not forcibly cancelled: the process-wide scan slot
stays held until pending work and directory cleanup settle. Repeated calls start
no additional inventory work while that slot is occupied. Configuration errors
throw before scanning. Filesystem failures become issues and other configured
roots can still be inspected within the same request's remaining budget.

Roots must be host-selected absolute directories below a filesystem/drive root.
Relative paths, filesystem roots, network shares and file roots are refused.
Overlapping roots are refused unless trusted exact target selections prove that
their scanned regions are disjoint. Root ancestors and every visited path are checked with `lstat`
and exact canonical path comparison; symbolic links, junctions, short-name aliases,
noncanonical casing and canonical redirects are skipped. Producer/target/root
overlap checks conservatively fold casing even on case-sensitive filesystems. Nonregular objects are skipped. No file content is opened. Missing,
unreadable, linked, unsupported, depth-limited and explicitly excluded paths are
reported, never treated as zero bytes successfully inventoried.

This portable metadata walk is not an atomic filesystem snapshot. Concurrent
renames/link replacement can race the checks; it is intended for trusted local
roots, not an attacker-controlled namespace. A future executor must not use this
preview for deletion, and a stronger isolation boundary would require native
handle-relative traversal or a stable snapshot. No deletion implementation is
provided. File names, metadata and totals may change immediately after scanning.

## Verification handoff

Low-level tests are in `tests/host/StorageInventory.test.ts`. They cover registry
validation and immutability, file selectors, retention boundaries and future
mtime, persistent/sensitive/unknown protection, keep policies, exclusions, entry
and depth bounds, monotonic time exhaustion, cancellation, unsafe/overlapping and
missing roots, directory junctions/linked ancestors, hard links and preservation
of contents and modification times. Fixtures are temporary directories only.
Aggregate privacy/root isolation is covered in `tests/host/StorageInventorySettings.test.ts`;
REST/local authorization and forbidden input in `tests/api/StorageInventory.test.ts`;
client mapping, abort propagation and strict wire shapes in
`tests/client-sdk/StorageInventory.test.ts`.

Implementation-session verification was static inspection and whitespace checking;
no test, build, typecheck, live data scan, install or network command was run.
Astra should run the dedicated feature test files and host/API/protocol/SDK
typechecks, check unreadable-file
behavior under the target OS permission model, and verify Windows junctions and
API/Settings integration in its separate verification session. The page is indexed
in `docs/README.md`. API bindings, the host facade, protocol schemas and browser-safe
SDK entrypoints now include the aggregate read; no package manifest was changed.

## Settings API contract

The concrete wire type is `z.output<typeof StorageInventorySummaryView>`, exported
from `@agent-harness/protocol`. Its strict schema is defined in
`packages/protocol/src/wire/StorageInventory.ts`. The SDK exports browser-safe
`StorageInventorySummary = MethodResult<"config.storage_inventory">` and
`StorageInventoryCategory = StorageInventorySummary["categories"][number]`, and
`StorageInventorySource = NonNullable<StorageInventorySummary["sources"]>[number]` from
`@agent-harness/client-sdk`; they import no backend filesystem implementation.

The UI uses `client.getStorageInventory(options?)`, returning
`Promise<StorageInventorySummary>`. The generated equivalent is
`client.config.storageInventory({}, options)`. REST is
`GET /api/v1/harness/config/storage_inventory`, method `config.storage_inventory`,
with strictly empty params. No paths, filters, tenant ids, policy changes, raised
limits or execution flags are accepted. Access requires authentication,
`config:admin`, the current host tenant and host-operator authority.

The browser-safe SDK type `StorageInventorySummary` has this camelCase shape
(the wire converts field names to snake_case; enum values keep snake_case):

```ts
type StorageInventorySummary = {
  sources?: StorageInventorySource[]; // the additive source contract below
  mode: "preview";
  generatedAtMs: number;
  status: "complete" | "partial";
  stopReason: "entry_limit" | "time_limit" | "cancelled" | null;
  limits: { maxEntries: number; maxDepth: number; maxDurationMs: number };
  visitedEntries: number;
  categories: {
    classification: "transient" | "cache" | "diagnostic" | "persistent" | "sensitive" | "unknown";
    retentionDays?: number[];
    files: number;
    observedBytes: number | null;
    candidateBytes: number;
    candidateFiles: number;
    protectedFiles: number;
    oldestAgeMs: number | null;
    newestAgeMs: number | null;
    retention: { keepFiles: number; ageBasedFiles: number; expiredFiles: number };
    protectionReasons: { reason: "unknown_producer" | "protected_classification" | "keep_policy" | "within_retention" | "invalid_metadata"; files: number }[];
  }[];
  issues: { reason: "unsafe_root" | "missing_root" | "linked_path" | "unreadable" | "unsupported_type" | "excluded" | "depth_limit" | "not_configured"; count: number }[];
  excludedAreas: ("session_data" | "tenant_data" | "unapproved_roots")[];
  totals: { observedBytes: number | null; candidateBytes: number; candidateFiles: number; protectedFiles: number };
};
```

Categories always contain six rows in the displayed classification order, with
zero observed file counts/null ages for empty categories. Unavailable or incomplete
source coverage makes affected byte totals null rather than zero. The response has no file names, relative
paths, root paths/ids, producer labels, exclusion explanations or raw errors.
`issues` aggregates reasons into at most eight rows; `protectionReasons` has at
most five rows per category. The owner coverage below defines the measured and
unavailable sources. Database files, attachments, plugin data, project working
folders, unknown/orphaned sessions and other tenants remain excluded. No totals
are inferred by enumerating a shared tenant directory. Missing configuration is
explicitly unavailable, while other proven configured sources can still be read.

## Expanded owner coverage

The API extends coverage without changing `getStorageInventory()` or its existing
fields. An additive optional `sources` array identifies six fixed source ids:
`speech_models`, `host_diagnostics`, `tool_output`, `session_jsonl`, `provenance`,
and `checkpoint_cache`. Each row contains `id`, `classification`,
`status: "complete" | "partial" | "protected" | "unavailable"`,
`reason: "not_configured" | "tenant_isolation" | "owner_unavailable" |
"selection_limit" | "scan_incomplete" | "keep_policy" | "unattributed_excluded" | null`,
`files: number | null`, and `observedBytes: number | null` (snake_case on the wire).
No source row contains a filesystem path or session/turn identity.

Session JSONL, provenance and checkpoint caches are protected and currently
unavailable with `tenant_isolation` whenever configured. Case-sensitive database
identities can collide in a case-insensitive filesystem, and a visible-page query
cannot exclude aliases in another tenant, another page, or retained/deleted data.
The current repository offers no bounded, cancellable authority proving exclusive
ownership for these namespaces. No database discovery or filesystem scan of them
is attempted. This deliberately fails closed rather than treating a page snapshot
or caller timeout as proof. Custom trace/archive owners remain unavailable.

Diagnostics (`hostLogPath()`, process-global) and tool output (`toolOutputDir`,
lossy `spillFolderOf`) lack sufficient tenant ownership proof, so their source rows
are unavailable with `tenant_isolation`, and no filesystem scan is attempted.
Unconfigured/unavailable/incomplete sources force the corresponding category's
`observedBytes` and the overall `totals.observedBytes` to null; file counts continue
to mean observed files only. A partial response is not a whole-host total. Known
empty, successfully inspected sources can report zero; unavailable sources cannot.

| Source | Owner evidence | What is measured |
| --- | --- | --- |
| `speech_models` | `HostOptions.speech.dataDir`; `speech/ModelManager.ts` | Explicit `speech/models` cache; persistent/keep. |
| `host_diagnostics` | Process-global `core/HostLog.ts:hostLogPath`; `Serve.ts` configures logs and sidecar output | Unavailable: configured log files are not tenant partitioned. No guessed sibling-log scan. |
| `tool_output` | `HostOptions.toolOutputDir`; `agent/tools/Bash.ts:spillFolderOf`; `ToolOutput.ts` | Unavailable: normalization removes characters/lowercases/truncates identities, so a folder cannot establish exclusive tenant ownership. |
| `session_jsonl` | Host trace-seam service presence; `sessions/Trace.ts:sessionPrefix` | Unavailable: no all-tenant/all-page authority proves case-folded exclusive ownership; sensitive/keep, never scanned. Every configured owner reports `tenant_isolation`, including custom stores. |
| `provenance` | Host archive-service presence; `trace/Archive.ts:provenanceFile` | Unavailable: case-folded turn ownership, other pages/tenants, retained and `_unattributed` data cannot be excluded authoritatively; sensitive/keep, never scanned. |
| `checkpoint_cache` | `HostOptions.snapshotsDir`; `Snapshots.ts:gitDir` | Unavailable: shared session-id namespaces can alias across tenants/pages; sensitive/keep because checkpoints contain project source. Never scanned. |

`StorageInventorySource` is exported from the SDK. It is inferred from the same
optional wire `sources` schema; older summary fixtures/servers remain valid.
`status: "protected"` means the selected scope was measured and retention forbids
candidacy, including a known empty scope. `partial` means its byte total is
unknown even if some file counts were observed; `unavailable` has null file count
and byte total. The six classification rows remain unchanged for compatibility.
`excludedAreas.session_data` currently covers all JSONL/provenance/checkpoint data.
The optional source ids and status/reason enum values remain backward compatible.

New focused tests: `tests/host/StorageInventorySelection.test.ts` proves exact
selection, no sibling traversal, validation and disjoint regions under overlapping
parents, canonical casing and case-only collisions.
`tests/host/StorageInventoryOwners.test.ts` covers shared-namespace refusal,
zero underlying DB work across repeated concurrent requests, and hard-link
omission before Settings aggregation while ordinary speech cache stays measurable. API and SDK tests cover source rows and legacy compatibility.
None were executed in this implementation session. Astra must verify these tests,
package types, Windows path behavior and the integrated Settings presentation.

## Configured retention durations

The exact SDK addition is `StorageInventoryCategory.retentionDays?: number[]`,
also reachable as `StorageInventorySummary["categories"][number]["retentionDays"]`.
The wire field is optional `categories[].retention_days`; the existing schema
mapper converts it to camelCase for both REST and local `getStorageInventory()`.
No method signature or existing required field changed. Older responses and
fixtures that omit the field remain accepted.

New responses emit a sorted array of distinct nonnegative day values computed
from actual configured age policies (`maxAgeMs / 86_400_000`), without rounding;
for example, twelve hours and seven days become `[0.5, 7]`. Zero means a genuinely
configured zero-age policy, not an unknown duration. The field contains no
estimated/default expiry inferred from file age or extension. At most 128
configured producer durations are represented.

| Policy/coverage | Representation and meaning |
| --- | --- |
| Applicable age policy for transient/cache/diagnostic data | Its numeric day duration appears once, including when a file is still within retention. This does not make the file a candidate. |
| Configured tool-output root with unavailable tenant-isolated measurements | Transient `retentionDays: [7]` reports the existing sweeper's configured policy. Source remains unavailable, bytes remain null, and no files become candidates. |
| Keep/manual owner-managed retention | `retentionDays: []`; `keepFiles` counts observed files with keep policies. No automatic expiry is implied. |
| Persistent or sensitive/protected classification | `retentionDays: []`, even if inconsistent producer metadata contains an age policy. Protection wins; `expiredFiles` never counts these protected files. |
| Unknown producer/classification | `retentionDays: []` plus unknown/protection metadata; an unknown duration is never encoded as zero days. |
| Legacy response without duration metadata | `retentionDays` is absent; the client must treat the duration as unavailable. |

`retention.expiredFiles` counts observed age-policy candidates only; age alone
never declares protected data expired. Duration metadata can be present without
any observed files because it describes configuration, not measured storage.
Existing source availability, exclusions, classification and preview decisions
remain authoritative. This endpoint neither changes nor executes retention.

Focused coverage adds distinct/fractional/zero durations, configured-but-unavailable
storage, retained files, manual policies, protected/unknown data, optional legacy
wire compatibility and snake_case-to-camelCase client mapping. Tests and typechecks
remain deferred to Astra.

API/SDK round-trip coverage now supplies a synthetic host aggregate containing
`retentionDays: [0, 0.5, 7]`, checks REST `retention_days`, and decodes it through
`getStorageInventory()`. Legacy source/duration omission remains absent over both
REST and local clients. Invalid negative/nonnumeric host output is rejected at
the API boundary with a generic coded error; schema cases also reject null,
scalar, null members, NaN, infinity, excessive policy counts and out-of-range
values. SDK source mapping preserves partial status and null bytes.

Ownership/timeout findings remain covered by `StorageInventoryOwners.test.ts`:
ambiguous shared identity roots are unavailable, repeated concurrent requests start
zero ownership DB operations, and a hard-linked model file contributes no metadata.
`StorageInventory.test.ts` covers the monotonic filesystem time limit/cancellation
and link exclusion across classifications. `StorageInventorySelection.test.ts`
covers case-folded overlaps and canonical spelling. These are written regressions;
no execution or passing test result is claimed in this session.

## Scan admission, deadlines and stalled filesystem work

The production `inventoryStorage` export owns one shared scan slot per process
(`STORAGE_INVENTORY_MAX_ACTIVE_SCANS = 1`) and has no pending request queue.
The slot remains occupied after a caller times out or cancels until its filesystem
operation and all directory-iterator cleanup have actually settled. A permanently
stalled operation can therefore leave this process's inventory capacity occupied;
it cannot cause repeated inventory calls to accumulate stalled filesystem work.
Other host filesystem features do not use this inventory slot.

| State/event | Result |
| --- | --- |
| Idle, valid nonempty scan | Admit one request; state becomes running. |
| Running, deadline or cancellation | Return a copied partial snapshot; state becomes draining while underlying work remains. |
| Running/draining, another nonempty request | Return a fresh partial result with zero visited entries and per-root `excluded` issues (`detail: "scan_capacity"` internally). Start no filesystem work and queue nothing. |
| Worker and cleanup settle | Release the slot; a later request can start a fresh scan. |
| Final EOF/cleanup or final result assembly observes abort/deadline | Report partial, never complete; cancellation takes precedence over an earlier stop reason. |

Settings maps capacity exclusion to existing aggregate exclusion/incomplete-source
indicators; it never receives another request's paths, rows, timestamps or results.
Only slot occupancy is shared. Each response copies its files, decisions, retention
metadata, issues and totals, so a late worker error cannot mutate a returned result.
Root/target/exclusion validation still happens per request. Empty selections and
already cancelled calls start no inventory filesystem work.

The caller deadline relies on a responsive JavaScript event loop; it cannot
preempt synchronous native code or cancel a kernel filesystem call. Inventory I/O
is sequential inside the one admitted worker, and open directory handles are
bounded by the existing depth cap. A directory that opens after cancellation is
closed without reading its contents, while retaining the slot until close settles.
There is no forced slot reset, automatic background retry or result cache.

`createStorageInventoryReader(filesystem)` supplies an isolated adapter/slot for
focused tests. Production request handlers must reuse the singleton export and
must not create a new reader per request. `StorageInventoryConcurrency.test.ts`
uses controlled filesystem promises to cover retained capacity after timeout,
no cross-request observations, immutable returned snapshots, release after late
failure/close, and cancellation at final EOF. No tests were executed in this session.
