# Code graph

The plugin `code-graph` (`plugins/code-graph/plugin.json`, module `@agent-harness/plugin-code-graph/CodeGraph`) builds and queries a persistent, incremental symbol and call-reference graph over a repository or git worktree family. It is mounted in `config/plugins.yaml`, `apps/agent-harness-api/resources/plugins.desktop.yaml` and `apps/agent-harness-api/src/Modules.ts`, and registers one read-only tool: `code_graph`.

## Store and worktree sharing

Each git repository family shares one SQLite database in WAL mode with FTS5 symbol search under `<dataDir>/families/<family_id>.sqlite` (for example `./code-graph/families/<family_id>.sqlite` in the desktop profile, or `./data/code-graph/families/<family_id>.sqlite` in `config/plugins.yaml`).

- **Git worktree sharing (`--git-common-dir`).** Sibling worktrees resolve to the same canonical git common directory and share a single family database. Parsed file payloads live in content-addressed `file_blobs` keyed by blob SHA-256, while each worktree tracks its own path-to-blob bindings. Creating or switching to a sibling worktree reuses already-indexed blobs without re-parsing unchanged files.
- **Body-edit early cutoff (`surface_sha`).** Every parsed file computes both a full content hash and a `surface_sha` over its exported declaration surface (names, kinds, signatures and export table). When an edit only changes implementation bodies inside a file without altering its exported surface, `surface_sha` stays identical and dependent files skip cascading re-resolution.
- **Secret and binary exclusion.** Files flagged by `holdsSecrets` (such as `.env`, private keys or credential files), binary files and excluded directories (`node_modules`, `.git`, build outputs) are never indexed or sliced into tool output.

## Off the main loop

The host runs the graph in its own process loop, so the graph never blocks it. The child processes (`git rev-parse` for the checkout identity, `git diff` for `impact` on a diff, `rg` for the residual check) start asynchronously, each with a timeout that kills the child. Indexing yields to the event loop: the file walk and the per-file parse loop run in slices of at most about 20 ms, then continue on the next loop turn. The final write of an index run is one synchronous `BEGIN IMMEDIATE ... COMMIT` transaction, so a reader never sees a half-built graph. There is no worker: the plugin-workers plan is not built. `CodeGraphService.ensureIndexed` keeps one build per root: a second caller for the same root awaits the build that runs. The tool handler returns a promise.

## State machines

Three pure state domains govern index lifecycle, per-file freshness and caller certainty:

1. **`RepoIndexState`** (`unindexed`, `indexing`, `ready`, `stale`, `degraded`, `failed`): tracks the lifecycle of a worktree's graph snapshot from initial scan through incremental refresh or recoverable parse degradation.
2. **`FileFreshness`** (`clean`, `drifted_on_disk`, `missing_on_disk`, `excluded`): compares the indexed blob SHA and mtime against the live working tree at query time.
3. **`CallerCertainty`** (`exact`, `ambiguous`, `dynamic_possible`, `unknown`): classifies how completely incoming callers of a symbol are known. When certainty is `unknown` (for example, unindexed dynamic dispatch, external entrypoints or incomplete coverage), `impact` refuses to claim "zero callers" and explicitly warns of zero-caller false-negative risk.

## The tool `code_graph`

One read-only tool (`access: read`), parameterized by `op` (default `explore`):

| Op | Purpose | Answer |
|---|---|---|
| `explore` (default) | Rank symbols and call paths matching a query or focal symbol/path | Score-proportional `<line>\t<code>` spine slices for top hits, plus off-spine signature skeletons and call edges |
| `impact` | Analyze upstream callers, downstream callees and blast radius of a symbol or file edit | Graph callers with `CallerCertainty`, zero-caller risk protection on `unknown` certainty, and an `rg` lexical residual cross-check for dynamic, string or unparsed references |
| `outline` | Summarize the symbol hierarchy and exports of a file or directory | Declarations, kinds, line spans and signature skeletons |
| `status` | Report index health for the active workspace | `RepoIndexState`, family database identity, indexed blob/symbol counts and drifted file summary |

### Output budget, anti-mis-slicing and recoverable misses

- **Budgeted spine (`< 22,000` characters).** Responses stay strictly under 22,000 characters. Top-ranked focal symbols render full `<line>\t<code>` source slices proportional to their relevance score, while lower-ranked or neighboring symbols degrade gracefully to compact signature skeletons.
- **Anti-mis-slicing on `drifted_on_disk` files.** Before slicing source lines from disk, the tool checks `FileFreshness`. If a file is `drifted_on_disk` relative to its indexed blob spans, `code_graph` either refreshes the file first or suppresses stale span slicing and warns that on-disk lines have shifted—never slicing mismatched line numbers from a mutated file.
- **Non-error guidance on misses.** When a queried symbol, path or filter matches nothing, `code_graph` returns a structured non-error answer with nearby FTS5/prefix candidates or narrow next-step guidance rather than throwing a tool error.

## Public imports

Consumers that reference the plugin in TypeScript use its public package entries:

```ts
import codeGraphPlugin from "@agent-harness/plugin-code-graph/CodeGraph";
```
