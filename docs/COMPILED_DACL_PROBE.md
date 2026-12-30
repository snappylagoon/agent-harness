# Compiled Windows DACL asset probe

`G50-CompiledLocalDacl` is a Windows-only, explicitly opt-in Golden check. It builds a test-only companion executable with [BuildSidecar.ts](../scripts/BuildSidecar.ts), using the same text import of [LocalWindowsDacl.ps1](../packages/sessions/src/files/LocalWindowsDacl.ps1) as the production adapter. It adds no production CLI command, HTTP route or desktop control endpoint.

From the repository root in Git Bash, after separately authorizing compilation and execution:

```bash
GOLDEN_LOCAL_DACL_COMPILED=1 bun --no-env-file --no-install run golden --tier=app --only=G50-CompiledLocalDacl
```

Without the environment flag the test is skipped, including in an ordinary app-tier run. A skip supplies no verification evidence. Explicit opt-in on another platform fails. The check needs the existing Windows Bun installation, installed repository dependencies (including the local libsql native addon required by the packager), Windows PowerShell, and its C# compiler. It does not install dependencies or request model services or network access.

## What a successful run proves

The compiled fixture imports the real asset unmodified and appends a test-only PowerShell suffix. It invokes the asset's `Initialize-LocalDaclVerifier` and actual `LocalBlobDaclVerifier.Descriptor` predicate against three in-memory security descriptors:

| Descriptor | Required result |
|---|---|
| Current Windows user owns a protected private DACL granting that user full control | Accept |
| Same descriptor plus Everyone full control | Refuse |
| Current-user full control without DACL protection, while protection is required | Refuse |

All three results must match. The fixture sends UTF-8 JSON over redirected stdin containing a fresh random nonce and a synthetic path-shaped value with an accent, CJK character, supplementary Unicode character, quote and brackets. The suffix uses strict UTF-8 decoding and compares exact values before returning an ASCII nonce-bound success marker. The compiled caller requires exit zero, empty stderr and the complete matching marker. Empty output, a refusal, a stale fixed marker, malformed input or missing compiler cannot count as success.

The executable runs with a fresh scratch working directory outside the source directories, so loading the embedded scripts does not depend on finding their source files there. The scratch directory itself has a non-ASCII prefix. Child environments are restricted to Windows system paths and the run's temporary/cache directories; provider settings and local build profiles are not inherited. No credentials or external application data are supplied.

## Limits and process ownership

This companion uses the sidecar packager; it is not the shipped sidecar executable. It proves embedded text survives that compile path and can initialize and execute the descriptor policy. It does not prove production startup, host routes, real filesystem ownership, ancestor traversal, handle pinning, namespace races, collection or deletion. The Unicode assertion covers the test suffix's stdin boundary; it does not call `Test-LocalWindowsNamespace` or establish production filesystem path handling. The real namespace verifier is never called. Descriptors and the path-shaped input remain in memory; no ACL is read from or applied to a target file.

Both compilation and the executable use Golden's existing Windows Job supervisor. It owns descendant processes, including PowerShell and compiler children, and refuses breakaway. Compilation has a 120-second deadline, the native subprocess has a 20-second deadline, and the compiled run has a 30-second deadline. Deadline or output-budget failure cancels the owned job, then forces the retained supervisor if necessary; unconfirmed termination fails the test. A 15-second heartbeat makes progress visible, with at most 1 MiB captured per stream per phase.

The check retains its own synthetic binary, compiler scratch, job status and bounded stdout/stderr logs under the printed `agent-harness-golden-dacl-*` temporary directory. It does not automatically purge them or any other directory. The packager may write build artifacts and the PowerShell compiler may write temporary files inside the run directory; neither fixture changes ACLs.

## Verification handoff

The implementation was inspected statically only. The probe, compilation and Golden test have not been executed. An authorized Windows verifier should run the exact command above and retain the Golden report plus the printed artifact directory. A passing result requires the test assertion and confirmed job termination; a skip or source syntax check is insufficient. Report phase, deadline/output failures and retained logs if it fails. No live UI interaction or message Send is involved.

Sources: [Golden test](../tests/golden/host/CompiledLocalDacl.golden.test.ts), [compiled entry](../tests/golden/fixtures/CompiledLocalDacl.ts), [native fixture suffix](../tests/golden/fixtures/CompiledLocalDacl.ps1).
