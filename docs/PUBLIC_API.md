# Public API and versioning

A package exposes its **entries** and nothing else. An entry is a module its `package.json` names in `exports` without a condition: the
root (`"."`, the package's `src/index.ts`) and, where a program names a module itself, a few exact paths. A consumer (an example, a
program in another repository) imports entries only. Every other file is internal: it can be renamed, split or deleted in any commit.

## The entries

| Package | Entries | What a consumer takes from them |
|---|---|---|
| `@agent-harness/sessions` (server only) | `./selfedit` | `SelfEditPreparationAdapter` and typed request/capture/receipt/ports for trusted worktree and opaque environment provisioning; no lifecycle runner or browser-safe runtime |
| `@agent-harness/playwright-runner` (server only) | `.` | `createManagedExecutor`, typed request/start/result/cancel contracts and refusal reasons; S0 has not passed and the factory never starts execution; no browser-safe runtime export |
| `@agent-harness/script-runner` (server only) | `.` | `run`, `resolveRuntime`, `invalidateRuntime`, `buildEnv`, `reduceRun` with `RunPhase`, `parseEnvelope`, `clampTimeout`, the request/result types, `ScriptLanguage` and `ScriptRunnerErrorCode` ([SCRIPT_RUNNER.md](SCRIPT_RUNNER.md)); no caller yet |
| `@agent-harness/core` (browser entry) | `./ModelSelection` | `LOCAL_REASONING_CHOICES`, `ReasoningChoiceKind`, `reasoningChoices`, `adaptReasoningEffort`, `localReasoningChoice`, `providerDisplayName` and the selection types; pure model selection with no generation schemas, client, provider bindings or I/O |
| `@agent-harness/core` (browser contracts) | `./OperationContracts`, `./ProfileContracts`, `./ToolContracts`, `./SkillContracts`, `./ModelContracts`, `./ConversationContracts`, `./TextTokenContracts`, `./JsonContracts` | Browser code imports the relevant contract directly to avoid loading server dependencies from the package root. |
| `@agent-harness/core` | `.` | `assertNever` and `ignoreUnknown` (re-exported from the protocol), messages (the `stored_file` source), generation, the model client and its defaults, operations, clock, ids, `AiCaller`, `AiCallerKind`, `AiErrorCode`, the agent definition kit (`parseAgentYaml`, `AgentDefinitionSchema`, `agentRevision`, `agentToYaml`, `agentWidenings`, `AgentScope`, `AgentRole`; docs/AGENTS.md), `SessionActionErrorCode`, `SKILL_MENTION_LIMITS` and `skillMentions` (docs/COMMANDS.md, "Skill mentions"), `mediaTypeFor`, the file resolver kit (`IAiFileResolver`, `AiFileResolvingGenerator`, `aiFileDelivery`, `aiFileRefOf`, `storedFileTextPart`, `storedFileBytesPart`, ...) |
| `@agent-harness/agent` | `.`, `./HostTools`, `./HostMcp`, `./SessionText` | Hosts use `HostTools` for tool composition and access controls and load `HostMcp` for the MCP runtime and HTTP transport. `SessionText` exposes `CANCELED_TEXT`. The root exports `AiAgent` (with `compact`, whose outcome is `CompactionOutcome` over `CompactionKind`), the response, events and the tool surface (`tool`, `builtinTools`, `AiToolAccess`, `fnmatchCase` (shell patterns over tool names), `ScreenedRuntime` and `IAiRedactor`, a screen over tool results), harness registry; the hooks (docs/HOOKS.md): `HookDispatcher`, `HookEvent` and the catalogue (`HOOK_EVENTS`, `hookEventName`), `HookDecisionSchema`, `TurnHooks`, and the hook types (`HookInput`, `HookHandler`, `HookPayload`, `HookVerdict`, ...); `agent.onHook`, `agent.gate`, `agent.useHooks` |
| `@agent-harness/sessions` (adapter types) | `./RepositoryContracts` | Storage adapters import repository interfaces and supporting types for `ISessionUnitOfWork` here. |
| `@agent-harness/sessions` (adapter helpers) | `./RepositoryRuntime` | Storage adapters use shared search, statement hashing, turn cause and usage aggregation helpers. |
| `@agent-harness/sessions` | `.`, `./services`, `./files/Extractor`, `./auth/Authenticator`, `./secrets/SecretStore` | the records, the agent source, the unit-of-work type; the session operations a program calls (`runSessionOperation`, `listOperationRuns`, `getOperationRun` and `renderSessionExport`, docs/AGENT_SESSIONS.md; `createSession`, `generate`, `executeTurn`, `searchSessionHistory`, `createSessionEnv`, the attachment operations `attachFile`, `listSessionFiles`, `getSessionFile`, `readSessionFile`, `deleteSessionFile`, `collectFileBlobs`, `releaseFileBlobs`, `fileRefOf`, ...); `fileTools` (the `attachment_list` and `attachment_read` runtimes); the ingestion operations `ingestPending`, `drainIngestion`, `drainBackground` and `ingestStateAtAttach`, and the records `SessionFileUnit`, `FileIngestState`, `FileIngestError`, `FileUnitKind` and `VectorOwnerKind.FileUnit`; `./files/Extractor` is the extractor port and `FileExtractors` ([EXTRACTION.md](EXTRACTION.md)) |
| `@agent-harness/plugin-secrets` | `.`, `./Db` | the `secrets` seam plugin (the root is the plugin file a plugins file names) and its helpers: `SecretStore`, `createSecretStore`, the `env` and `file` providers, `SecretRedactor`, `secretRef`, `resolveSecretField`, `liveSecrets`, `liveRedactor` ([SECRETS.md](SECRETS.md)); `SecretStore.addProvider` with the port types is the extension point for a plugin that adds a scheme; `./Db` is the encrypted secret store of [SECRETS_STORE.md](SECRETS_STORE.md): `createDbSecretProvider`, `setSecret`, `deleteSecret`, `listSecrets`, `rotateMasterKey`, `rotateDataKey`, `defaultMasterKey` (not loaded by a plugins file); the port is `@agent-harness/sessions/secrets/SecretStore` |
| `@agent-harness/plugin-extractors` | `.` | `defaultExtractors()` and the extractors (text, docx, pptx, xlsx, pdf, legacy) of [EXTRACTION.md](EXTRACTION.md); no plugin files: it is not loaded by a plugins file |
| `@agent-harness/storage` | `.`, `./Adapter` | Applications use the root for `openStorage`, `IStorage` and capability types. Database drivers use `Adapter` for MikroORM hooks, transaction policies and vector index setup. |
| `@agent-harness/kernel` | `.`, `./Capabilities`, `./Manifest` | `bootHarness`, `definePlugin`, the registries and the service shapes. The two subpaths expose capability parsing and manifest validation without loading host boot code. |
| `@agent-harness/plugin-lint` | `./PluginRelease` | The CLI and release script share `releaseLayout`, `releaseAssets` and `runRelease` to plan and build plugin bundles. |
| `@agent-harness/protocol` | `.`, `./methods`, `./wire`, `./Never`, `./BuiltinTools`, `./PluginCapabilities`, `./TurnOutcome` | Browser clients can import tool names, plugin capabilities and turn outcomes directly from the last three subpaths. The root provides the contract of the API ([PROTOCOL.md](PROTOCOL.md)): `METHODS`, `METHOD_LIST` and `DOMAINS` (103 methods: params and result as zod, transport, REST route, errors, scope), `defineMethod`, `SCOPE_TABLE`, the wire types and views, the envelope, `ERROR_TABLE` and the error code lists, `PROTOCOL_VERSION` and `versionsMeet`, `WsFrame` and the control messages, `FeedLine`, `toWire` and `fromWire`, `verbatim`, `toOpenApi` and `toJsonSchemaBundle`, `assertNever` and `ignoreUnknown` (the one definition; `./Never` is the light entry `core` imports); depends on `zod` only; not in the `sessions` or `host` entries |
| `@agent-harness/api` (an app, `apps/agent-harness-api`) | `.`, `./Serve` | the API server ([API_SERVER.md](API_SERVER.md)): `createDispatcher(host)` and its types, `HOST_BINDINGS` and `HOST_STREAMS`, `startApiServer`, `ApiError`, `describeError`, `scopeAllows`, `SERVER_VERSION`; `./Serve` is `serve(argv, env)`, what the program runs |
| `@agent-harness/event-bus` | `.` | the event bus ([EVENT_BUS.md](EVENT_BUS.md)): `BusEvent`, `NewEvent`, `EventType`, `matchTopic`, `Bus`, `MemoryBus`, `runConsumer`, `ConsumerStore`; no dependency; nothing imports it yet |
| `@agent-harness/openrouter` | `.` | the OpenRouter API shapes ([OPENROUTER_API.md](OPENROUTER_API.md)): the zod schemas generated from the vendored spec (`zChatRequest`, `zChatResult`, ... with their types by `z.input` and `z.infer`), the name map and the stream helpers; depends on `zod` only; browser-safe; no package imports it yet |
| `@agent-harness/client-sdk` (an SDK, `sdks/agent-harness-client-sdk`) | `.`, `./testing` | the browser-safe client ([CLIENT_SDK.md](CLIENT_SDK.md)): `createClient`, `createLocalClient`, `AgentClient`, `AgentError`, the stream types; `createFakeLocal` for tests and demos; re-exports `assertNever` and `ignoreUnknown` of the protocol (the app imports them here) |
| `@agent-harness/cli` (an app, `apps/agent-harness-cli`) | `.` and the `agent-harness` / `agha` programs | the command line ([CLI.md](CLI.md)); the programs are the surface, the entry exports the command table |
| `@agent-harness/host` | `.` | `createHost` (option `hooks`), the loops, the file and secret methods and the auth methods (`authenticate`, `createApiToken`, `listApiTokens`, `revokeApiToken`; types `ApiTokenActor`, `CreateApiTokenInput`, `CreatedApiToken`; the `audit` kind of `HostEvent`) ([HOST.md](HOST.md), [AUTH.md](AUTH.md)) |
| `@agent-harness/plugin-auth` | `.`, `./Auth` | the token format and hash (`newApiToken`, `parseApiToken`, `hashTokenSecret`, `verifyTokenSecret`, `hashStaticToken`), the pepper (`pepperSourceOf`), the authenticators (`DatabaseAuthenticator`, `StaticAuthenticator`, `LaunchAuthenticator`), the chain `Auth`, `FailureCounter`, the audit kinds (`AuthAuditKind`), `AuthService`, `liveAuth`, and the plugin a plugins file names ([AUTH.md](AUTH.md)) |
| `@agent-harness/harnesses` | `.` | the CLI harness bindings and the model gateway |
| `@agent-harness/harnesses` (desktop build) | `./BuildEnvironment` | Desktop build scripts use `codexBuildEnvironment` and `antigravityBuildEnvironment`. |
| `storage-mikro-libsql`, `-sqlite`, `-postgres` | `.` | the driver `openStorage` loads |
| `@agent-harness/plugin-commands` | `.`, `./Directory`, `./Examples`, `./Sessions`, `./Turns`, `./Memory`, `./Files`, `./Models`, `./Debug`, `./Client` | the commands plugins a plugins file names, and from the root the pure parts a host builds on ([COMMANDS.md](COMMANDS.md)): `resolveCommand` and its types (`Resolution`, `ResolutionKind`, `CommandStanding`, `DisabledReason`), `buildCatalogue`, `parseArguments`, `expandTemplate`, `parseCommandFile`, `ClientAction`, `COMMANDS_DIR_ENV` |
| `@agent-harness/plugin-*` | `.` and one path per plugin file a plugins file names | the plugins (`@agent-harness/plugin-clock/System`, `.../plugin-providers/Fake`, ...); the helpers that bundles share (`plugin-harnesses/Errors`, `plugin-tools/Runtime`, `plugin-models/Entry`) |

Browser code imports `@agent-harness/core/ModelSelection` through its exact public export, rather than the core root or internal source paths. Its runtime dependency closure contains only the pure selection modules and shared effort vocabulary. Generation settings preserve their existing effort exports from that same owner; the client SDK remains protocol-only.

The session-owned automation catalogue adds `AutomationScript`, `AutomationManifest`, `AutomationScriptDocument`, `AutomationScriptSummary` and `IAutomationScriptRepository` to the sessions entry, and `createAutomationScript`, `updateAutomationScript`, `listAutomationScripts`, `getAutomationScript`, `deleteAutomationScript` with their input types to its existing `./services` entry. `IHost` exposes those five methods. Core re-exports `AUTOMATION_DOCUMENT_KIND`, `AUTOMATION_SOURCE_MAX_BYTES` and `AutomationScriptState` from the protocol's single definitions. The SDK derives `automation.scripts.*` and exports the document/summary types, `AUTOMATION_SOURCE_MAX_BYTES` and `CONFIG_DOCUMENT_KINDS`; see [PROTOCOL.md](PROTOCOL.md#automation-source-catalogue). No runtime executor is part of these browser-safe contracts.

The exact list is the `exports` map of each workspace package's `package.json` (`packages/*`, `apps/*`, `sdks/*`, `plugins/*`,
`tooling/*`); the names an entry exports are in its `src/index.ts` (or the file the path names). `config/plugins.consumer.yaml` shows a plugins file written with specifiers only.

## What resolves, and for whom

`ConfigDocumentKind` and `isConfigDocumentKind` are exported by the protocol and client SDK for configuration-only version history. Their registry excludes session-owned automation source, whose authorized catalogue is a separate API.

```json
"exports": { ".": "./src/index.ts", "./System": "./src/System.ts", "./*": { "repo": "./src/*.ts" } }
```

- A consumer has no condition: `@agent-harness/core` resolves, `@agent-harness/core/Ids` does not (`Cannot find module`).
- The `repo` condition maps `./*` to any source file. The repository's own code is resolved with it, so tests and the packages keep their
  deep imports:
  - **tsc**: `customConditions: ["repo"]` in `tsconfig.base.json`.
  - **Bun**: Bun reads conditions from the command line only (`--conditions repo`; not from `bunfig.toml`, `tsconfig.json` or the
    environment), which `bun test` and every spawned `bun` would have to repeat. `tsconfig.base.json` therefore also carries `paths`
    (one `@agent-harness/<pkg>/*` row per package), which Bun applies to the files the tsconfig governs: the library, `tests/` and
    `examples/`. A file in another project has its own tsconfig, so its imports follow `exports`. That is what keeps a consumer out of
    the internals while the library, which the consumer links, still reaches its own sibling packages.
  - **The hot-reload bundler** does not resolve `@agent-harness/*`: they are external, and the bundle `require`s them from the plugin
    file's folder, under the same rule. A plugin row that names a path its package does not export fails with
    `package "<name>" does not export "<path>"` (`MissingExportError`); it is not imported behind the reloader's back.
- A consumer that type-checks the linked source with `tsc` needs `"customConditions": ["repo"]` too, because the library's own deep imports are
  part of its program. That lets `tsc` see the internals; it does not make importing them supported.

## Adding to the public API

1. Export the name from the entry (the package's `src/index.ts`), or from the plugin file a path names.
2. A new path (a plugin file a plugins file names, a barrel that must stay out of the root): add the exact key to `exports`, above `./*`.
3. List it here if it is a new entry, and in `CHANGELOG.md` under **Added**.
4. Never add `"./*": "./src/*.ts"` without the `repo` condition: `tests/guards/PublicSurface.test.ts` fails.

## Guards

- `examples/`, `docs/` code blocks, `README.md` and `config/` import entries only (fails on any internal import).
- Deep imports between library packages are counted per pair of packages (`deepImport` in `tests/guards/ratchet-exceptions.json`) and may
  only shrink. Lower the number in the change that removes the imports. To retire a pair: widen the entry, then
  `bun scripts/PublicImports.ts --write <package folder>` (it rewrites an import where every name is exported by an entry and leaves the rest).
- State machine ratchets (`sm:*` in the same JSON; `tests/guards/StateMachineGuards.test.ts`): a new type with two lifecycle booleans, a status beside two `| null` members, `loading` beside `failed`, an unclosed `switch` on `.kind` or the like in a void function or a loop, or a component with three nullable `useState` fails; fix it with one enum or union, one step function and an exhaustive `switch` ending in `assertNever` (`ignoreUnknown` to skip an unknown wire value on purpose), then lower the count. `bun scripts/StateMachineReport.ts` (optional) prints the counts per package. A second definition of `assertNever` fails the helper-duplication guard.
- A pattern in an `exports` map is given to the `repo` condition only; a consumer-style project (no condition) imports the entries and cannot import an internal path.
- `bun scripts/PublicImports.ts [--write] [paths]` is the codemod. Without `--write` it reports.

## Versioning for a consumer pinned to a commit

There is no registry and no build (docs/PACKAGES.md): a consumer pins a commit or a tag (`v0.x.y`, docs/RELEASING.md). The public API is
the entries above, and a change to one is announced in `CHANGELOG.md`:

- **Added**: a new entry, name or path.
- **Changed (public API)**: a rename, a removal, a changed signature, a changed wire or table name of something an entry exports. Each line
  names the entry (`core`, `sessions/services`) and the replacement.
- Anything internal (a file, a name an entry does not export) is not listed: it may change in any commit.

Read **Changed (public API)** between your pin and the commit you move to; it is the whole list of what can break you.

The three public SDKs (`@agent-harness/client-sdk`, `@agent-harness/plugin-sdk`, `@agent-harness/ui-sdk`) also have offline
release producers with one coordinated version (`bun run build:sdks --out <dist-dir>`, docs/RELEASING.md "SDK releases").
They write installable folders under `<dist-dir>/sdks/` with explicit `exports`, bundled JavaScript and complete declarations,
plus `<dist-dir>/manifests/compatibility.json` recording the coordinated version, host protocol and UI-contract
compatibility, peers, exports, per-file SHA-256 and aggregate integrity. The source pin and CHANGELOG rules above still
govern a checkout consumer; the released folders are installable without the workspace graph and upgrade together by their
coordinated version and manifest.

The local self-edit S1 contract exports `SelfEditJob`, `SelfEditPhase`, `SelfEditEventKind`, `SelfEditEvent`, `nextSelfEditState`, `SelfEditCreateSchema`, `SelfEditExecutionMode`, `SelfEditChildBinding`, `SelfEditChildState` and `CreateSelfEditInput` from `@agent-harness/core`. `@agent-harness/sessions` exports `SelfEditJobRecord`, `selfEditJobRecord` and `ISelfEditJobs`; its `./services` entry exports `SelfEditJobsService` and its options/command input types. Only a trusted effect adapter submits verified facts through that service; the host and protocol expose create, status, cancel and retry, with the fixed `selfEditJobStatus` projection exported by `@agent-harness/host`. The [protocol catalogue](specs/PROTOCOL_CATALOGUE.md#428-local-self-edit-jobs) describes authorization and the boundary before runner integration.

The exact `@agent-harness/protocol/AutomationExecution` entry owns the browser-safe `ManagedExecutor` port, execution identities, immutable policy snapshots, public-origin normalization, hard ceilings and opaque artifact/read/release contracts. Core re-exports these session-facing types and policy helpers. This leaf performs no launch or I/O; its policy cannot grant local/private destinations or application authority. Runtime admission remains unavailable until a supported native backend is proven; the port alone does not provide execution.

The server-only runner compatibility entry re-exports `protocol/AutomationExecution`; it depends on protocol, and host depends on runner for concrete admission. Sessions consume core/protocol contracts rather than importing a runtime implementation. These workspace edges add no external runtime install and do not enable execution.

The automation feature branch adds session run/grant/artifact records and repositories, the canonical `nextAutomationRun` reducer and trusted `applyAutomationRunEvent` service port. Only the host effect owner supplies lifecycle receipts. `IHost` and protocol expose grant request/get/list/decide/revoke, run start/get/list/cancel/retry and artifact get/list/read/promote; the SDK derives those methods and exports `AutomationRun`, `AutomationGrant` and `AutomationArtifact` view types. Public run views omit source, inputs, tenant and blob keys. Production starts explicitly persist `rejected/runtime_unavailable` while no attested activated bundle exists. See [AUTOMATION.md](AUTOMATION.md) for permissions, artifact handling and the runtime gate.

Host has an explicit workspace dependency on plugin-tools so its server-owned catalogue integration can reuse the public `registerRuntime` adapter. The dependency closure is acyclic; protocol and SDK retain their browser-safe boundaries. This metadata addition does not register tools or enable execution.

The exact `@agent-harness/protocol/BrowserAutomation` entry owns strict browser-safe typed visible-page requests, receipts, identity fencing and bounded capture ports. Core re-exports its contracts. Navigation grants and native-controller bootstrap fields are trusted host/native inputs, never model arguments or ordinary-token authority. The private claim/receipt/capture/release path constants describe a separate capability-authenticated relay; this pure leaf implements neither issuance nor transport. Snapshot nodes omit editable values, and screenshot completion does not attest arbitrary-source executor exit. Production binding and genuine model-driven visible browser acceptance remain separate requirements; arbitrary Playwright execution remains unavailable.

The agent root entry exports `HostedTool`, `AiToolUnion`, `AiToolSpecSchema` and `modelSchemaOf` for host-owned tool factories. `IRegistryAgentSpec.turnTools` composes a trusted generation runtime through the existing registry runtime, approval and redaction path. `HostedAnswer` receives the live call/timeout `signal` beside its conversation identity, so journal service work can roll back cancellation.

The feature branch exposes `browser.actions.pending` and `browser.captures.get/list/read/promote` through the derived SDK and matching `IHost` methods. Capture reads are scoped verified inert downloads; promotion explicitly uses attachment permission/policy. The trusted in-process `IHost.browserAutomationRelay` carries native claims, candidate receipts, bounded PNG upload and separate capture/page cleanup acknowledgements; `createBrowserControllerBridge` accepts `onControllerChanged` for metadata-only binding. Its relay/operation types have one pure owner in `protocol/BrowserAutomation`; sessions consume the core reexports, with no sessions-to-runner or sessions-to-protocol dependency edge. The public sessions services entry explicitly exports the durable automation run/artifact services and typed browser service ports, so packaged consumers resolve the same functions as repository builds.

Native page cleanup uses the separate private `BrowserControllerPrivatePath.PageRelease` endpoint and `BrowserPageRelease` contract. Every private page request carries a host-issued `cleanupOperationId`; an owned fixture also carries its retained `listenerGeneration`. A cleanup receipt must match the full page/controller/lease identity, cleanup operation and exact fixture reference. The native owner may report `closed` only after exact view/browser-process/profile disposal proof; `cleanup_unconfirmed` preserves custody. Input revocation, takeover, hidden UI and requested close do not confirm disposal.

`createBrowserControllerBridge.closeInputs()` aborts input operations and retains the private credential solely for PNG/page release. Those cleanup routes require the separate injected `assertCleanupLive` while closing; the ordinary input assertion cannot serve as a fallback. `onInputsClosed` binds the Host relay's closing mode, and a retiring slot cannot be replaced until its native lifecycle owner settles and revokes it. These are private native lifecycle hooks, never user-token or model APIs. Listener retention and orderly native/engine stop completion remain separate implementation/proof requirements; a typed cleanup port alone does not provide them.
