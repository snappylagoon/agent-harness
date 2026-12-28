Status: Approved plan, implementation in progress. Baseline dev at fcf0387c1.

# Agent Harness SDK and Plugin Architecture Consolidation

## Problem and scope

Application SDKs, engine libraries, official extensions and lint tooling currently share two workspace roots. Release scripts and guards infer ownership from those paths. Make each SDK independently consumable and keep one authoritative source for every official plugin inside this repository. An Angular application such as Genspire must be able to integrate without adopting the desktop UI or cloning the engine.

Limit changes to standalone Agent Harness. Leave Genspire, genspire-workspace, pins, external repositories, catalogues and registry publication alone. Preserve Cordis, the kernel, embedded operation, desktop design, runtime concurrency defaults, identifiers, configuration, aliases, grants and existing public package names.

## Baseline and compatibility

At fcf0387c1 the sequential G00-typecheck passed the root, 57 packages and four apps in 412 seconds. All 33 official plugin sources passed isolated SDK compilation. The lint allowance list is empty. The latest guard run had 103 passes and six inherited evidence failures (repository_agent_instructions, note_project, note_folders, note_git_render, note_environment, note_user). They require real benchmark reports. Do not refresh hashes or relax guards to accommodate moves. Full golden acceptance remains open.

Record manifest names, exports, entrypoints, capabilities, host bindings, runtime dependencies, workers, release producers and physical path consumers before moving their owners. Compare identities and behavior across each move. Reproduce with bun run golden --only=G00-typecheck,G00-guards --jobs=1, bun run lint:plugins and bun scripts/PluginSdkTypesCheck.ts. Run expensive checks serially and record tested revisions and inherited failures.

## Target ownership

| Current source | Destination | Public identity or role |
|---|---|---|
| apps/agent-harness-client-sdk | sdks/agent-harness-client-sdk | @agent-harness/client-sdk |
| packages/plugin-sdk | sdks/agent-harness-plugin-sdk | @agent-harness/plugin-sdk |
| packages/ui-sdk | sdks/agent-harness-ui-sdk | @agent-harness/ui-sdk |
| packages/plugin-lint | tooling/plugin-lint | @agent-harness/plugin-lint |
| packages/plugin-<id> for the inventory below | plugins/<id> | @agent-harness/plugin-<id> |
| apps/ | apps/ | API, desktop and CLI composition roots |
| packages/ | packages/ | Internal core, kernel, protocol, events, agent, sessions, storage, harnesses and host libraries |

Keep runtime composition in config/, automation in scripts/, verification in tests/ and usage guides in docs/. Provide examples/client, examples/plugin and examples/ui-plugin. Keep generated releases outside tracked sources.

## Runtime and dependency rules

    Application or desktop/CLI -> Client SDK -> API -> host -> kernel and engine
    Host -> configured official or external extension -> Plugin SDK
    Desktop -> UI contribution -> UI SDK

Keep local dispatch and embedded transports. The host owns composition, injection and shared runtime identities. Libraries stay independent of concrete extensions. Plugins use registered services, capabilities and events through documented contracts and declared dependencies. Enforce private import restrictions through lint, release input checks and isolated consumers. Browser entrypoints exclude server code. Preserve authorization, tenant and owner isolation across requests, subscriptions, grants and plugin operations.

* Client SDK supports network and local connections, authentication, projects, sessions, messages, turns, streaming, subscriptions, assignments, agents, models, providers, questions, approvals, tools, capabilities and exposed plugin management. Verify cancellation, reconnect, typed errors and protocol compatibility. Browser use requires no React, Bun runtime or ORM.
* Plugin SDK supports lifecycle, services, events, capabilities, tools, agents, providers, models, storage, permissions, configuration and testing. Distinguish public authoring contracts from advanced host bindings for official integrations. Keep private implementations out of releases. Retain Wave files until domain ownership and compatibility are clear.
* UI SDK keeps React extension support for panels, views, actions, menus, theme, notifications, host components, lifecycle, supported services, building and registration. Keep this optional for Client SDK consumers.

## Plugin inventory and migration batches

| Batch | Package suffixes |
|---|---|
| 3A | clock, capability-sample |
| 3B | tools, script-tools, code-graph, code-review, commands, extractors, issue-gate, mcp, skills |
| 3C | providers, models, harnesses |
| 3D | data, notes-data, storage, auth, secrets |
| 3E | agent, agents, projects, prompts, seams, trace |
| 3F | browser-tools, computer-tools, computer-use-dictation, dictation |
| 3G | ui, marketplace, council, task-board |

Adjust ordering for real dependencies. Prove Clock end to end first, then Council as the host-binding and browser case before generalizing to the other 31. Use native moves, retain one source per package and resolve by package name. Verify registry lookup, configuration, bindings, worker entrypoints, isolated compilation, lint and lifecycle in each batch.

Use existing manifests for stable ID, package/version, SDK and host compatibility, provided and required or optional services, capabilities, schema, exports, dependencies and UI contributions where applicable. Keep library-only packages valid. Add entrypoint, plugin, configuration, services, tools, tests and README files as needed.

## Release and authoring workflow

Coordinate versions initially. Emit dist/sdks/{client-sdk,plugin-sdk,ui-sdk}, dist/plugins/<id> and dist/manifests/compatibility.json. Ship JavaScript, declarations, explicit exports, correct dependencies and peers, compatibility ranges, integrity data and installation instructions. Verify releases without unpublished paths or implicit workspace resolution. Allow independent versioning when needed.

Workspace, external local and packaged plugins share one lifecycle. Inventory existing CLI operations before adding proposed agent-harness plugin create, validate, test, build, install and dev commands. Scaffold, resolve dependencies, lint, test in a disposable host, package, validate, install, exercise, reload and disable or uninstall. Reject incompatible artifacts before activation and preserve the prior working installation on failure.

## Delivery and exit criteria

Use sdk-plugin-consolidation as the integration branch with one owner per shared file. Begin inventory and infrastructure together. Keep each migration independently verifiable.

| Wave | Work and completion evidence |
|---|---|
| 0 | Capture the inventory, architecture, path assumptions, release mechanisms and reproducible baseline above. Document discrepancies before relocation. |
| 1 | Support apps/*, packages/*, sdks/*, plugins/* and tooling/* before moving sources. Share discovery where repeated. Preserve preflight, sequential typechecking, TS configs, lint and dependency scans, golden selection, SDK generators, build and desktop packaging, releases, fixtures and docs checks. Compare complete workspace sets. |
| 2 | Move the three SDKs and lint tool individually. Verify stable names, exports, runtime identities and standalone builds after each move. |
| 3 | Move all 33 packages in batches. For Clock prove released SDK compilation, lint, packaging, registration, execution, reload and disposal. Exercise Council host and browser contracts. Require zero duplicate sources and zero new allowances. |
| 4 | Standardize SDK releases and migration policy. A clean external fixture installs and uses each SDK with complete declarations, browser safety where applicable and no engine source. |
| 5 | Verify representative packaged plugins against version, dependency, grant and ownership rules. Test shared identity, private module refusal, activation, rollback, reload and removal. |
| 6 | Provide CLI workflow, reusable test utilities, examples, error guidance and upgrade docs. Demonstrate an empty project reaching a working plugin without cloning the engine. |
| 7 | Verify all workspaces, golden checks, zero lint violations and allowances, 33 isolated consumers, SDK isolation, host bindings, API and CLI smoke tests, desktop packaging, external installation, browser use, compatibility and docs. Report inherited failures separately and require no new failures. |

Update current documentation alongside implementation. Record evidence and remaining limits here as waves land. External Genspire integration follows this milestone.
