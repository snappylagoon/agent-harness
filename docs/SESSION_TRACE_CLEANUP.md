# Session trace cleanup

Automatic trace deletion is disabled. Host deletion, startup and recovery do not
invoke the trace collector. Session rows can be deleted while JSONL files remain.
No live data is scanned or migrated by this revision.

Host maintenance and plugin bindings consume the public backend entry
`@agent-harness/sessions/services`. Its selected cleanup exports keep ownership
implementation files package-local; consumers do not rely on repo-only paths.

Enabling automatic deletion requires a production adapter that proves exclusive
ownership across every host, reader and writer. `LocalTraceStore` has no such
capability, so `purgeTrace` defers it even when this process has no active writers.
A process-local registry is not evidence that another host has finished I/O.

| State | Event | Result |
| --- | --- | --- |
| No recorded trace write | Session creation or message branching | No reservation or cleanup ticket |
| No recorded trace write | Tracing absent, write disabled, or session deleted unused | No reservation or cleanup ticket |
| Active session | Writable trace span created | Exact-session store observations and indexed case-folded namespace observation |
| Observed namespace | Another legacy alias writes or an update races | Ambiguous evidence; turn execution continues |
| Observed trace | Deletion commits | Retained ticket; observations do not prove exclusive ownership |
| Session | Deletion rolls back | Rows and trace files remain; ticket rolls back |
| Pre-verified pending ticket | Store/fence unavailable, busy reader/writer, I/O failure | Pending with backoff |
| Pre-verified pending ticket | Exclusively owned purge completes | Purged tombstone |
| Any ticket | Stale acknowledgement | Version check preserves the newer result |

Creation and real message branches do not enumerate session or deletion-ticket
history. There is no 4096-row cutoff and no reservation for an unused session,
even with tracing configured. An attempted writable trace creates observations
in the existing document repository through indexed keys. Exact-session write
records distinguish an untraced alias from another alias that has written.
Tracing disabled with `write: false` creates no cleanup observation.

The first store observation is not promoted to verified ownership. Legacy
case-equivalent sessions can both execute turns. An alias collision downgrades
the namespace instead of throwing a cleanup conflict; observed or ambiguous
namespaces remain ineligible for automatic purge. Old files without write
observations are retained without inventing ownership or retry records. Existing
trace namespace/ticket tombstones still prevent reuse of recorded IDs.

Deletion also records a separate, indexed retired-ID marker for every root and
started descendant in the same transaction, including never-traced sessions.
Creation refuses retired IDs and their case-equivalent spellings with a version
conflict. Rollback removes the marker along with the deletion. These markers
survive restart and are not released when the process-local queue drains: runtime
owners lack generation fencing, so this revision permanently retires deleted IDs.
Existing legacy aliases that still have session rows remain usable. This runtime
identity policy is separate from trace/provenance ownership.

Store identity is captured alongside span creation in `TurnExecute.ts`, using
the same trace settings for its writer. It is not inferred at deletion. Exact
write observations retain the store identities even if the folded namespace
becomes ambiguous. A store scope is an adapter identity, not proof of exclusive
access or a filesystem inode fence. Tests seed synthetic pre-verified tickets to
exercise maintenance; production observations are never promoted by those tests.

Deletion discovers the started tree, locks all IDs in sorted order, rediscovers
the tree, and checks session/activity state in the same unit. A changed set is a
retryable conflict. Child creation locks and rechecks its parent; normal turn
admission locks its session. Message forks and their own started descendants
remain outside the source's started tree.

Session deletion retains native harness state, tool-output spills, snapshot
folders and checkpoint caches, including root, descendant and legacy data.
Native state keyed by case-equivalent IDs can refer to the same folder on Windows;
path containment alone cannot establish exclusive ownership. Spill naming folds case and strips punctuation:
`abcdefgh` and `abcd-efgh` share a folder. Snapshot names such as
`LegacySnapshot88.git` and `legacysnapshot88.git` alias on Windows. Neither path
format proves ownership. Session deletion invokes neither snapshot removal nor
snapshot settlement waits. A separate age-based spill retention policy remains
separate from session deletion.

Post-commit terminal, MCP and binding effects enter a per-host queue, deduplicated
by session ID and action. Terminal shutdown has first priority, including when
another deletion arrives during a drain. Each pass has a two-second caller budget
and at most 64 attempts. Unattempted work survives busy returns, timeouts and caps;
subsequent bounded passes drain it automatically. Failed work retains its error
and retries with backoff from one second to one minute. Queue status exposes
pending work and failures; logging is not the only record of deferred work.

Every agent terminal closure is awaited with all-settled semantics. One fast
failure cannot release the gate while another closure is pending. All rejection
causes are preserved in an AggregateError and retained for retry.

Attachment rows are hard-deleted with sessions, so deletion also records FK-free
blob intents in the existing document repository. Immediate release, background
collection, browser/computer capture cleanup, automation artifacts and plugin-file
cleanup use the same durable ownership and versioned acknowledgement path.

A writer first stages bounded bytes to learn their canonical tenant/hash key,
registers a durable token and source owner, commits, then calls put. Attachments
and plugin files remove that token in the transaction publishing the reference;
captures and automation artifacts already have a durable staged reference and
remove it after actual put completion. Branches fence reference publication on
the same row. A caller timeout does not remove a writer token. Uncertain writers
survive restart and never expire into deletion authority.

A namespace identity is diagnostic evidence, not ownership of an object. Cleanup
requires a backend-issued proof containing the database coordination authority,
logical generation and immutable object identity, plus deleteOwned that atomically
checks that proof and fences every writer through actual deletion completion.
Identity/stat/hash checks followed by unconditional deletion are forbidden.
Credentials are excluded from proof and identity.

MemoryFileStore implements the conditional contract with an exact object token and
a per-key gate. A different database authority or uncoordinated put retains the
shared object; replacement gets a distinct object token. The check and underlying
delete run inside one gate, and every put waits until actual completion.
LocalFileStore issues proof for new admitted objects in a controlled store-local
namespace. Its lazily opened Bun SQLite coordinator at
`.local-blobs/ownership.sqlite` uses full synchronous commits, expected revisions
and an operation ID shared by all store instances and application databases.
Every put and low-level delete claims this owner before touching stored bytes.
An operation waits at most two seconds for contention, then refuses; it never
steals a crashed operation or expires ownership by time. Database handles close
after each transaction, including failures.

Logical keys stay `tenant/aa/bb/sha256`. Admitted bytes are flushed, then linked
exclusively into `.local-blobs/objects/<objectId>/blob`. Object directories are
created exclusively and never removed/reused, including after deletion. The
coordinator records the authority, logical generation, object ID, canonical key
and physical file identity/size before put returns. Same-authority/generation puts deduplicate; another
authority, generation or uncoordinated put at that exact key permanently retains
the shared object. A case-folded slot never authorizes reuse of another exact
canonical key. A distinct spelling on a case-sensitive filesystem can use its
own retained legacy file without changing the existing mapping. There is no process-local lock standing in for durable ownership.

| Native owner | Event | Result |
| --- | --- | --- |
| Idle | Claim commits | Durable operation ID excludes every store writer |
| Claimed | Native I/O and acknowledgement finish | Same operation/revision updates mapping and clears exclusion |
| Claimed | Crash or acknowledgement failure | Operation stays held across restart; explicit recovery required |
| Owned object | Exact proof, no canonical replacement | Atomically detach to an exclusive quarantine, verify physical identity, unlink that private name, acknowledge Deleted |
| Owned object | Foreign admission or unowned canonical replacement | Retained; no collector unlinks the canonical path |
| Deleted object | Later put | New exclusive object ID; old proof cannot delete it |

Existing canonical files stay readable with ranges/head and never gain creation
proof. They also take precedence over a managed mapping if an unowned replacement
appears. Garbage collection never unlinks these reusable canonical names: a
concurrent canonical replacement cannot become the target of an old deletion.
The managed source name is atomically detached before physical identity is checked;
a replaced object is retained and linked back without overwriting a concurrent
replacement. Once restoration creates a hard link, matching device/inode and
link counts prove the quarantine name is an extra link; only that extra private
link is removed while the operation fence is held. An unconfirmed restoration
keeps its quarantine bytes. Quarantine directories remain exclusive and never
reused. Explicit low-level delete keeps its exact current-key scope and requires the same private permission checks for managed objects. It uses the same native
owner; collectors exclusively use deleteOwned.

Local path walks inspect every ancestor, reject symbolic links/junctions, check
exact directory-entry spelling below the root, and compare real physical paths
against that root before legacy reads or hard-link creation. Mapped reads, ranges,
head, deduplication and both deletion paths require the complete canonical key;
the folded slot/hash is not a tenant authorization boundary. Legacy fallback
uses only its own physically verified canonical file.

Owned cleanup additionally requires enforceable private namespace permissions.
On POSIX, the root must belong to the current UID and deny group/other writes;
ancestor permissions must prevent remapping (a sticky parent protects an
owned child). Private staging, coordinator and object directories must belong
to that UID with no group/other permissions, and immutable files must have the
same ownership and restricted mode. The coordinator file must also belong to
the current UID and deny group/other writes. Unverified permissions retain bytes.
Windows mode bits cannot certify a DACL. `LocalWindowsDacl` invokes the system
Windows PowerShell without profiles, using a bundled read-only Win32 verifier.
Binary stdin is explicitly decoded as strict UTF-8, with encoding auto-detection
and invalid-byte replacement disabled, before JSON parsing or path inspection.
It opens ancestors from the drive root downward with `OPEN_REPARSE_POINT`,
`READ_CONTROL` and no delete sharing, then reads each handle with `GetSecurityInfo`.
Only local fixed NTFS volumes qualify. The root must have a protected DACL, be
owned by the current user, and grant active full control to that user; private
directories, the coordinator file and immutable blob must likewise be user-owned
and grant no nonzero access outside that user and SYSTEM. Inherited private ACEs
are accepted only within this verified chain. Ancestors must have trusted owners
(current user, SYSTEM, Administrators or TrustedInstaller) and no active untrusted
delete-child, delete, write-DACL, write-owner, generic-write/all or maximum-allowed
grant. Null/empty DACLs, deny/object/callback/unknown ACEs, links, unsupported
volumes, unavailable native tooling and the 20-second subprocess deadline all
refuse the capability. No ACL result is cached. ACLs are never provisioned or
modified by the adapter, and this capability adds no purge trigger.

`tests/files/LocalWindowsDaclFixture.ps1` supplies synthetic descriptor policy
cases without reading or changing live filesystem ACLs. Positive Local ownership
and host file fixtures share `tests/files/LocalPrivateRoot.ts`: only within a
brand-new disposable container, its Windows helper calls native `CreateDirectory`
with a protected user/SYSTEM DACL at creation. An existing target is refused;
there is no ACL setter or production provisioning path. Negative fixtures keep
separate untrusted roots. `tests/files/LocalOwnership.test.ts` exercises the actual native
verifier against protected non-ASCII paths and refused roots, plus malformed
UTF-8, UTF-16 and JSON input. These cases are covered by Golden G00-full along
with the preserved host release assertions. This follow-up was reviewed
statically only: native compilation/execution, packaged asset loading and
positive Windows filesystem release assertions still require execution. Default
temporary-directory ACLs are not a substitute for private-root provisioning;
unverified production roots remain legacy/unowned.

All private paths must remain adapter-controlled; concurrent remounting, editing
or replacing private files by the same UID/administrator is outside this
protocol. Reliable SQLite locking/sync and hard links are required. Missing
mapped bytes or uncertain operations require retention/recovery. Root identity
changes refuse old proofs.

Acknowledgement retries last at most two seconds and apply only to confirmed
SQLite contention before a transaction or after a confirmed rollback. Every retry
uses the original operation ID, revision and encoded outcome; native file I/O is
never repeated. Version conflicts, unknown commit outcomes and rollback failures
leave the operation fenced.

Independent writable application databases must use distinct authority IDs. A
copied authority ID denotes the same logical owner and cannot safely be reused
by independent database clones without re-admission; automatic clone discovery
is not implemented.
Private metadata, quarantined mismatches and empty object/operation directories
intentionally remain; automatic
repair, tombstone pruning, remote filesystem certification and destructive legacy
migration are not implemented. Non-ASCII or trailing-dot/space tenant names are
unproven and use the retained legacy representation.

S3FileStore uses the locked Smithy signer for version-aware PUT and DELETE,
with a durable conditional ownership record shared across application databases.
Only a successful PUT version receipt can create its proof; HEAD never supplies
creation evidence. A collector fences writers before deleting that exact version.
Foreign authority admission, legacy or null versions and uncertain native work
remain retained. Ownership records never expire or disappear during cleanup.
The bucket must support immutable versions, strong reads and conditional PUT,
and all application writers must honor the adapter's fence. See
[FILES.md](FILES.md#s3-version-ownership) for states, permissions and limits.
Existing host release assertions are unchanged; live S3 acceptance is pending.

| Blob state | Event | Result |
| --- | --- | --- |
| Open | Writer registers | Durable writer token, committed before put |
| Open with writers | Last reference removed | Pending intent; deletion returns without waiting for put |
| Backend-proven open with no writers | Collector wins CAS, all reference classes count zero | Deleting operation committed before conditional physical I/O |
| Deleting | Another writer or branch attempts admission | Version conflict; generation cannot be reused |
| Deleting | Actual delete succeeds | Deleted generation and versioned cleaned intent |
| Deleting | Conditional adapter proves actual failure settlement | Reopen for bounded retry through the same collector |
| Deleting | Crash, uncertain remote error or lost ownership acknowledgement | Keep the fence; no time-based takeover |
| Deleted with pending intent | Collector restarts after known completion | Acknowledge without repeating physical deletion |
| Legacy or mismatched evidence | Collection requested | Retain bytes and evidence |

Reference checks include session files, artifacts, active artifact staging,
browser/computer captures and plugin files. They fold tenant case and trailing
dots/spaces conservatively for Windows aliases. Non-ASCII tenants with the same
hash retain bytes conservatively across database collations. Cleanup-only staging is excluded after its durable intent
exists. The winning ownership CAS serializes these reads with every publisher.
After committing the exclusive claim, the collector invokes only deleteOwned
with the captured native proof, awaits actual I/O, purges obsolete attachment
rows and acknowledges by version.
A stale acknowledgement cannot authorize deletion of a replacement generation.
Each pass attempts at most 64 intents. A durable ordinal rotates blocked tickets
without depending on clock movement; keyset paging advances unreferenced-row
discovery beyond blocked old candidates and wraps in a later bounded pass. Both
cursors survive restart. Failures do not skip later intents.

Fresh verified last-reference blobs are released inline when runtime shutdown
work and the caller budget permit; deferred intents survive for the existing file
collector or explicit collectFiles after restart. A disabled loop needs explicit
collection. Uncertain claims require positive settlement evidence before recovery;
this revision offers no automatic adjudication or time-based release for them.
The shared session database is only one part of authority: a backend must also
exclude other databases and protect the exact object. No persistent backend is
claimed to implement that fence here. Automatic trace purge remains disabled,
and runtime retired-ID fencing is a separate policy.

Proven put failures and confirmed publication rollbacks record a durable terminal
writer fact before releasing the token. Attachments and plugin files explicitly
confirm rollback before declaring publication failure. Contested acknowledgements
are reconciled in bounded, fair batches even if no file row or cleanup ticket was
published. A successful put with failed publication preserves an orphan intent.
Timeouts, ambiguous remote requests, failed rollback and uncertain commit never
count as settlement; their writers remain fenced. Proven failure cleanup does not
expire or infer ownership from time.

Post-commit work and explicit `collectSessionTraces` maintenance share a per-host
gate. A timed-out or cancelled call leaves that gate held until its actual work
settles. Busy deletion calls enqueue their runtime effects without starting more
database tasks. Already-started operations are not forcibly cancelled; a stuck
driver can stall that host's queue while the work remains visible and retained.
The returned budget is not proof of physical I/O completion.

The runtime queue is process-local because its terminal/MCP/binding owners are
process-local. Host disposal synchronously closes deletion/cleanup admission and
stops scheduled retries before teardown. It waits up to two seconds for admitted
deletion units and actual in-flight cleanup promises, including I/O left behind
by a caller timeout. A shutdown timeout raises SessionCleanupShutdownPending with
outstanding/retained counts and leaves dependencies mounted. Disposal can be
retried after those operations settle; admission remains closed. Effects of an
already-admitted deletion that commits during shutdown are retained for reporting
without starting more work. Failed cleanup causes remain in queue status. Only
then does owner/dependency teardown begin.

Plugin data owns an open/closing/closed cleanup lifecycle. Concurrent sweeps join
one actual promise. Shutdown stops its sweep/prune timers and new puts/sweeps,
and waits for existing sweeps, pruning and puts through publication and unit
disposal. Host shutdown checks this owner before unmounting kernel dependencies;
a pending report leaves disposal retryable. Capture/artifact persist and reconcile
operations also register runtime leases across their transaction boundaries.
Native puts retain separate leases through actual settlement even when a caller
timeout ends earlier; touched host units retain a lease through commit/disposal.
Standalone service callers without the environment lease hook must keep their
own transaction/storage dependencies alive through completion.

Deletion pages browser captures/pages and computer captures by record ID under
the session lock. A pending record beyond the first 200 still refuses deletion;
all ready/cleaned capture handles enter the durable cleanup queue. A cursor that
does not advance refuses the operation instead of deleting a partial scope.

Cleanup retention, retry, recovered-delete and writer-publication acknowledgements
check their expected versions. Writer settlement also verifies that its exact token
was removed from the same generation before returning success; a lost ownership
CAS rolls back partial acknowledgement writes and leaves its already-committed
terminal fact for bounded replay. An unconfirmed rollback propagates failure
instead of allowing the caller to commit those partial writes.
A failed CAS reports failure, never an unpersisted
release/retention outcome. Terminal writer facts remain available for replay;
PostgreSQL plugin writes acquire the event advisory lock before record write
locks, including ownership/coordinator changes in multi-blob transactions.
An abrupt process or supervisor failure still requires runtime-owner recovery;
this queue does not prove that an external child process died. Durable blob
intents and retained native files survive independently of the runtime queue.

Explicit trace maintenance examines at most four due tickets per pass, with
cancellation, isolated acknowledgement failures, and backoff from five seconds
to one hour. The adapter must hold its cross-host fence through actual I/O
settlement. No production implementation of that fence is claimed here.

Within one process, idle writers and writes outstanding after timeout retain
ownership until completion. `readTrace` holds reader ownership through generator
completion, return, cancellation and pending reads. Consumers must finish or
close generators; abandoning a paused generator cannot prove its reader ended.
Namespace comparisons fold case conservatively.

Only canonical `sessions/<sessionId>/` prefixes reach purge. Local path checks
reject traversal, absolute paths, device names, ambiguous Windows names and
ancestor or nested junctions/symlinks. Those checks alone are not a race-proof
filesystem fence. Provenance uses `provenance/<turnId>.jsonl` and retains its own
owner and retention policy.

Dedicated tests are `tests/sessions/SessionTraceCleanup.test.ts`,
`tests/host/SessionTraceCleanup.test.ts`, and the disposable subprocess fixture
`tests/host/SessionTraceCleanupProcess.ts`. Coverage includes real branches,
4095/4096/4097 history boundaries, disabled tracing, alias turns, snapshot and
spill/native-state preservation, concurrent deletions, trees exceeding 64 runtime
effects, terminal failure aggregation, retired-ID rollback/restart and descendant
reuse refusal, blob retention across store switches and delayed attachment
admission, ambiguous legacy keys, disposal with outstanding cleanup and deletion
admission, bounded shutdown refusal/retry, preserved closure failures, writer/reader
lifetime, stale acknowledgements and bounded cleanup gates. The subprocess fixture accepts only the expected conflict codes;
unrelated exceptions fail it. Astra must execute these tests and the owning
checks; no tests or builds ran in the editing session.

Successful native put followed by a confirmed publication rollback records the
returned native proof in a durable writer terminal fact, using the same settlement
path as plugin files. An uncertain outer commit or failed rollback keeps the
writer fenced. Identity read errors before delete invocation leave or reopen the same
versioned ownership claim and schedule a bounded retry; a changed identity marks
it retained. Once deletion may have been invoked, only adapter-proven settlement
can reopen the generation. A failed restoration CAS leaves the fence in place.

Native deletion outcomes use an explicit success/retained/failure union. Rejections
with null or undefined are failures with their original values, never success
sentinels; uncertain completion retains the deleting fence.
