import { describe, expect, test } from "bun:test";

import { HARNESS_NAME } from "@agent-harness/core/Identity";
import {
  ARCHITECTURE_COMPOSITION_ROOT_RULE,
  ARCHITECTURE_DEPENDENCY_DIRECTION_RULE,
  architectureDirection,
} from "@agent-harness/plugin-lint/ArchitectureDirection";
import type { ArchitectureEdge } from "@agent-harness/plugin-lint/Architecture";
import type { PackageManifest, Role, WorkspacePackage } from "@agent-harness/plugin-lint/Engine";
import type { Finding } from "@agent-harness/plugin-lint/Types";

const SCOPE = `@${HARNESS_NAME}`;
const folderOf = (dir: string): string => dir.split("/").pop()!;

const pkg = (
  dir: string,
  options: { readonly name?: string; readonly role?: Role; readonly manifest?: PackageManifest } = {},
): WorkspacePackage => ({
  dir,
  folder: folderOf(dir),
  name: options.name ?? `${SCOPE}/${folderOf(dir)}`,
  role: options.role ?? "library",
  manifest: options.manifest ?? {},
});

const finding = (specifier: string, extra: Partial<Finding> = {}): Finding => ({
  file: "src/A.ts",
  line: 1,
  specifier,
  form: "import",
  typeOnly: false,
  computed: false,
  ...extra,
});

const edge = (
  from: WorkspacePackage,
  target: WorkspacePackage | null,
  specifier: string,
  options: { readonly finding?: Partial<Finding>; readonly repoTarget?: string } = {},
): ArchitectureEdge => ({
  from,
  target,
  finding: finding(specifier, options.finding),
  ...(options.repoTarget === undefined ? {} : { repoTarget: options.repoTarget }),
});

const app = pkg(`apps/${HARNESS_NAME}-app`, { name: `${SCOPE}/app`, role: "composition" });
const api = pkg(`apps/${HARNESS_NAME}-api`, { name: `${SCOPE}/api`, role: "composition" });
const cli = pkg(`apps/${HARNESS_NAME}-cli`, { name: `${SCOPE}/cli`, role: "composition" });
const otherApp = pkg(`apps/${HARNESS_NAME}-app-e2e`, { name: `${SCOPE}/app-e2e` });
const unknownRoot = pkg(`apps/${HARNESS_NAME}-extra`, { name: `${SCOPE}/extra`, role: "composition" });
const host = pkg("packages/host", { name: `${SCOPE}/host`, role: "composition", manifest: { exports: { ".": "./src/index.ts" } } });
const hostExtra = pkg("packages/host-extra", { name: `${SCOPE}/host-extra` });
const core = pkg("packages/core", { name: `${SCOPE}/core`, manifest: { exports: { ".": "./src/index.ts", "./Authoring": "./src/Authoring.ts", "./*": { repo: "./src/*.ts" } } } });
const agent = pkg("packages/agent", { name: `${SCOPE}/agent`, manifest: { exports: { ".": "./src/index.ts", "./Authoring": "./src/Authoring.ts", "./tools/BuiltinNames": "./src/tools/BuiltinNames.ts", "./*": { repo: "./src/*.ts" } } } });
const kernel = pkg("packages/core/kernel", { name: `${SCOPE}/kernel`, manifest: { exports: { ".": "./src/index.ts", "./Authoring": "./src/Authoring.ts", "./*": { repo: "./src/*.ts" } } } });
const sessions = pkg("packages/sessions", { name: `${SCOPE}/sessions`, manifest: { exports: { ".": "./src/index.ts", "./Authoring": "./src/Authoring.ts", "./services": "./src/services/index.ts", "./*": { repo: "./src/*.ts" } } } });
const storage = pkg("packages/storage", { name: `${SCOPE}/storage`, manifest: { exports: { ".": "./src/index.ts", "./Storage": "./src/Storage.ts", "./*": { repo: "./src/*.ts" } } } });
const harnesses = pkg("packages/harnesses", { name: `${SCOPE}/harnesses`, manifest: { exports: { ".": "./src/index.ts", "./HarnessAcp": "./src/HarnessAcp.ts", "./*": { repo: "./src/*.ts" } } } });
const projectGit = pkg("packages/project-git", { name: `${SCOPE}/project-git`, manifest: { exports: { ".": "./src/index.ts", "./Git": "./src/Git.ts", "./*": { repo: "./src/*.ts" } } } });
const scriptRunner = pkg("packages/script-runner", { name: `${SCOPE}/script-runner`, manifest: { exports: { ".": "./src/index.ts" } } });
const protocol = pkg("packages/protocol", { name: `${SCOPE}/protocol`, manifest: { exports: { ".": "./src/index.ts", "./wire": "./src/wire/index.ts", "./*": { repo: "./src/*.ts" } } } });
const openrouter = pkg("packages/openrouter", { name: `${SCOPE}/openrouter`, manifest: { exports: { ".": "./src/index.ts" } } });
const eventBus = pkg("packages/event-bus", { name: `${SCOPE}/event-bus`, manifest: { exports: { ".": "./src/index.ts" } } });
const storageDriver = pkg("packages/storage-mikro-libsql", { name: "storage-mikro-libsql", manifest: { exports: { ".": "./src/index.ts" } } });
const tooling = pkg("tooling/plugin-lint", { name: `${SCOPE}/plugin-lint` });
const toolingExtra = pkg(`tooling/${HARNESS_NAME}-extra`, { name: `${SCOPE}/tooling-extra` });
const legacyLint = pkg("packages/plugin-lint", { name: `${SCOPE}/plugin-lint` });
const clientSdk = pkg(`sdks/${HARNESS_NAME}-client-sdk`, { name: `${SCOPE}/client-sdk`, manifest: { exports: { ".": "./src/index.ts" } } });
const pluginSdk = pkg(`sdks/${HARNESS_NAME}-plugin-sdk`, { name: `${SCOPE}/plugin-sdk`, manifest: { exports: { ".": "./src/index.ts" } } });
const uiSdk = pkg(`sdks/${HARNESS_NAME}-ui-sdk`, { name: `${SCOPE}/ui-sdk`, manifest: { exports: { ".": "./src/index.ts" } } });
const legacyClientSdk = pkg(`apps/${HARNESS_NAME}-client-sdk`, { name: `${SCOPE}/client-sdk` });
const legacyPluginSdk = pkg("plugins/plugin-sdk", { name: `${SCOPE}/plugin-sdk` });
const legacyUiSdk = pkg("packages/ui-sdk", { name: `${SCOPE}/ui-sdk` });
const clock = pkg("plugins/clock", { name: `${SCOPE}/plugin-clock`, role: "plugin", manifest: { exports: { ".": "./src/index.ts" } } });
const clockExtra = pkg("plugins/clock-extra", { name: `${SCOPE}/plugin-clock-extra`, role: "plugin" });

describe("the architecture dependency-direction policy allows", () => {
  const positiveCases: readonly {
    readonly label: string;
    readonly edge: ArchitectureEdge;
  }[] = [
    { label: "a plugin importing the public plugin SDK", edge: edge(clock, pluginSdk, `${SCOPE}/plugin-sdk`) },
    { label: "a plugin type-only importing the plugin SDK", edge: edge(clock, pluginSdk, `${SCOPE}/plugin-sdk`, { finding: { typeOnly: true } }) },
    { label: "a plugin dynamically importing the plugin SDK", edge: edge(clock, pluginSdk, `${SCOPE}/plugin-sdk`, { finding: { form: "dynamic" } }) },
    { label: "a plugin re-exporting the plugin SDK", edge: edge(clock, pluginSdk, `${SCOPE}/plugin-sdk`, { finding: { form: "export" } }) },
    { label: "a plugin importing the plugin SDK from a colliding plugins/ folder", edge: edge(clock, legacyPluginSdk, `${SCOPE}/plugin-sdk`) },
    { label: "a plugin importing an external package", edge: edge(clock, null, "zod") },
    { label: "a plugin importing a Node builtin", edge: edge(clock, null, "node:path") },
    { label: "a plugin importing its own package", edge: edge(clock, clock, `${SCOPE}/plugin-clock`, { repoTarget: "plugins/clock/src/index.ts" }) },
    { label: "the client SDK importing protocol", edge: edge(clientSdk, protocol, `${SCOPE}/protocol`) },
    { label: "the client SDK type-only re-exporting openrouter wire types", edge: edge(clientSdk, openrouter, `${SCOPE}/openrouter`, { finding: { form: "export", typeOnly: true } }) },
    { label: "the client SDK dynamically importing a protocol subpath", edge: edge(clientSdk, protocol, `${SCOPE}/protocol/wire`, { finding: { form: "dynamic" } }) },
    { label: "the client SDK importing an external package", edge: edge(clientSdk, null, "zod") },
    { label: "the UI SDK importing an external browser package", edge: edge(uiSdk, null, "react") },
    { label: "the UI SDK importing browser-safe protocol contracts", edge: edge(uiSdk, protocol, `${SCOPE}/protocol`) },
    { label: "the plugin SDK importing an engine authoring contract", edge: edge(pluginSdk, core, `${SCOPE}/core`) },
    { label: "the plugin SDK type-only re-exporting an engine contract", edge: edge(pluginSdk, core, `${SCOPE}/core/Authoring`, { finding: { form: "export", typeOnly: true } }) },
    { label: "the plugin SDK importing the kernel", edge: edge(pluginSdk, kernel, `${SCOPE}/kernel`) },
    { label: "the plugin SDK importing kernel Authoring", edge: edge(pluginSdk, kernel, `${SCOPE}/kernel/Authoring`) },
    { label: "the plugin SDK importing the agent Authoring entry", edge: edge(pluginSdk, agent, `${SCOPE}/agent/Authoring`) },
    { label: "the plugin SDK importing agent builtin tool names", edge: edge(pluginSdk, agent, `${SCOPE}/agent/tools/BuiltinNames`) },
    { label: "the plugin SDK importing sessions services", edge: edge(pluginSdk, sessions, `${SCOPE}/sessions/services`) },
    { label: "the plugin SDK importing sessions Authoring", edge: edge(pluginSdk, sessions, `${SCOPE}/sessions/Authoring`) },
    { label: "the plugin SDK importing the storage contract entry", edge: edge(pluginSdk, storage, `${SCOPE}/storage/Storage`) },
    { label: "the plugin SDK importing a harness authoring entry", edge: edge(pluginSdk, harnesses, `${SCOPE}/harnesses/HarnessAcp`) },
    { label: "the plugin SDK importing a project Git entry", edge: edge(pluginSdk, projectGit, `${SCOPE}/project-git/Git`) },
    { label: "the plugin SDK importing a protocol wire entry", edge: edge(pluginSdk, protocol, `${SCOPE}/protocol/wire`) },
    { label: "the plugin SDK importing the script runner root", edge: edge(pluginSdk, scriptRunner, `${SCOPE}/script-runner`) },
    { label: "the plugin SDK type-only importing UI SDK contracts", edge: edge(pluginSdk, uiSdk, `${SCOPE}/ui-sdk`, { finding: { typeOnly: true } }) },
    { label: "the plugin SDK type-only importing a legacy UI SDK from packages/", edge: edge(pluginSdk, legacyUiSdk, `${SCOPE}/ui-sdk`, { finding: { typeOnly: true } }) },
    { label: "the plugin SDK importing an external package", edge: edge(pluginSdk, null, "zod") },
    { label: "an app importing the client SDK", edge: edge(app, clientSdk, `${SCOPE}/client-sdk`) },
    { label: "an app importing an engine package", edge: edge(app, core, `${SCOPE}/core`) },
    { label: "an app importing the UI SDK", edge: edge(app, uiSdk, `${SCOPE}/ui-sdk`) },
    { label: "one app importing another app through its public entry", edge: edge(cli, api, `${SCOPE}/api`, { finding: { form: "dynamic" } }) },
    { label: "an app importing a legacy client SDK folder by identity", edge: edge(app, legacyClientSdk, `${SCOPE}/client-sdk`) },
    { label: "a host composition module importing a concrete plugin", edge: edge(host, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/PluginBindings.ts" } }) },
    { label: "a host non-composition file type-only importing plugin types", edge: edge(host, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/Env.ts", typeOnly: true } }) },
    { label: "a host package importing plugin SDK contracts", edge: edge(host, pluginSdk, `${SCOPE}/plugin-sdk`) },
    { label: "a host package importing UI SDK contracts", edge: edge(host, uiSdk, `${SCOPE}/ui-sdk`) },
    { label: "an engine library importing another engine library", edge: edge(core, kernel, `${SCOPE}/kernel`) },
    { label: "an engine library importing protocol", edge: edge(core, protocol, `${SCOPE}/protocol`) },
    { label: "tooling importing an engine package", edge: edge(tooling, core, `${SCOPE}/core`) },
    { label: "a colliding-named non-host package importing an engine package", edge: edge(hostExtra, core, `${SCOPE}/core`) },
    { label: "a client SDK importing itself", edge: edge(clientSdk, clientSdk, `${SCOPE}/client-sdk`, { repoTarget: `sdks/${HARNESS_NAME}-client-sdk/src/index.ts` }) },
  ];

  test.each(positiveCases)("$label", ({ edge: current }) => {
    expect(architectureDirection(current)).toEqual([]);
  });
});

describe("the architecture dependency-direction policy rejects", () => {
  const negativeCases: readonly {
    readonly label: string;
    readonly edge: ArchitectureEdge;
  }[] = [
    { label: "a plugin importing an engine package", edge: edge(clock, core, `${SCOPE}/core`) },
    { label: "a plugin type-only importing the kernel", edge: edge(clock, kernel, `${SCOPE}/kernel`, { finding: { typeOnly: true } }) },
    { label: "a plugin dynamically importing the host", edge: edge(clock, host, `${SCOPE}/host`, { finding: { form: "dynamic" } }) },
    { label: "a plugin re-exporting an engine package", edge: edge(clock, protocol, `${SCOPE}/protocol`, { finding: { form: "export" } }) },
    { label: "a plugin importing a sibling plugin with an overlapping folder prefix", edge: edge(clockExtra, clock, `${SCOPE}/plugin-clock`) },
    { label: "a plugin importing an app", edge: edge(clock, api, `${SCOPE}/api`) },
    { label: "a plugin type-only importing the UI SDK", edge: edge(clock, uiSdk, `${SCOPE}/ui-sdk`, { finding: { typeOnly: true } }) },
    { label: "a plugin importing tooling", edge: edge(clock, tooling, `${SCOPE}/plugin-lint`) },
    { label: "the client SDK importing an engine package", edge: edge(clientSdk, core, `${SCOPE}/core`) },
    { label: "the client SDK type-only importing the host", edge: edge(clientSdk, host, `${SCOPE}/host`, { finding: { typeOnly: true } }) },
    { label: "the client SDK importing a plugin", edge: edge(clientSdk, clock, `${SCOPE}/plugin-clock`) },
    { label: "the client SDK importing an app", edge: edge(clientSdk, api, `${SCOPE}/api`) },
    { label: "the client SDK type-only importing the UI SDK", edge: edge(clientSdk, uiSdk, `${SCOPE}/ui-sdk`, { finding: { typeOnly: true } }) },
    { label: "the client SDK importing the plugin SDK", edge: edge(clientSdk, pluginSdk, `${SCOPE}/plugin-sdk`) },
    { label: "the client SDK importing tooling", edge: edge(clientSdk, tooling, `${SCOPE}/plugin-lint`) },
    { label: "the UI SDK type-only importing an engine package", edge: edge(uiSdk, core, `${SCOPE}/core`, { finding: { typeOnly: true } }) },
    { label: "the UI SDK importing the host", edge: edge(uiSdk, host, `${SCOPE}/host`) },
    { label: "the UI SDK importing an app", edge: edge(uiSdk, api, `${SCOPE}/api`) },
    { label: "the UI SDK importing a plugin", edge: edge(uiSdk, clock, `${SCOPE}/plugin-clock`) },
    { label: "the UI SDK importing the client SDK", edge: edge(uiSdk, clientSdk, `${SCOPE}/client-sdk`) },
    { label: "the UI SDK importing the plugin SDK", edge: edge(uiSdk, pluginSdk, `${SCOPE}/plugin-sdk`) },
    { label: "the UI SDK importing tooling", edge: edge(uiSdk, tooling, `${SCOPE}/plugin-lint`) },
    { label: "the plugin SDK importing a concrete plugin", edge: edge(pluginSdk, clock, `${SCOPE}/plugin-clock`) },
    { label: "the plugin SDK type-only importing a concrete plugin", edge: edge(pluginSdk, clock, `${SCOPE}/plugin-clock`, { finding: { typeOnly: true } }) },
    { label: "the plugin SDK importing an app", edge: edge(pluginSdk, app, `${SCOPE}/app`) },
    { label: "the plugin SDK importing the UI SDK at runtime", edge: edge(pluginSdk, uiSdk, `${SCOPE}/ui-sdk`) },
    { label: "the plugin SDK importing the client SDK", edge: edge(pluginSdk, clientSdk, `${SCOPE}/client-sdk`) },
    { label: "the plugin SDK importing tooling", edge: edge(pluginSdk, tooling, `${SCOPE}/plugin-lint`) },
    { label: "the plugin SDK importing a legacy plugin-lint placed under packages/", edge: edge(pluginSdk, legacyLint, `${SCOPE}/plugin-lint`) },
    { label: "the plugin SDK importing the host package", edge: edge(pluginSdk, host, `${SCOPE}/host`) },
    { label: "the plugin SDK importing a host binding subpath", edge: edge(pluginSdk, host, `${SCOPE}/host/PluginBindings`) },
    { label: "the plugin SDK type-only importing the host package", edge: edge(pluginSdk, host, `${SCOPE}/host`, { finding: { typeOnly: true } }) },
    { label: "the plugin SDK importing kernel Boot", edge: edge(pluginSdk, kernel, `${SCOPE}/kernel/Boot`, { repoTarget: "packages/core/kernel/src/Boot.ts" }) },
    { label: "the plugin SDK relative-importing kernel Boot", edge: edge(pluginSdk, kernel, "../../packages/core/kernel/src/Boot", { repoTarget: "packages/core/kernel/src/Boot.ts" }) },
    { label: "the plugin SDK aliasing a kernel Boot path", edge: edge(pluginSdk, kernel, "@alias/kernel-boot", { repoTarget: "packages/core/kernel/src/Boot.ts" }) },
    { label: "the plugin SDK importing a storage ORM internal", edge: edge(pluginSdk, storage, `${SCOPE}/storage/src/orm/Mikro`, { repoTarget: "packages/storage/src/orm/Mikro.ts" }) },
    { label: "the plugin SDK relative-importing a storage ORM file", edge: edge(pluginSdk, storage, "../../packages/storage/src/orm/Models", { repoTarget: "packages/storage/src/orm/Models.ts" }) },
    { label: "the plugin SDK importing a script-runner internal", edge: edge(pluginSdk, scriptRunner, `${SCOPE}/script-runner/Run`, { repoTarget: "packages/script-runner/src/Run.ts" }) },
    { label: "the plugin SDK importing an unapproved event-bus package", edge: edge(pluginSdk, eventBus, `${SCOPE}/event-bus`) },
    { label: "the plugin SDK importing an unapproved storage driver", edge: edge(pluginSdk, storageDriver, "storage-mikro-libsql") },
    { label: "the plugin SDK importing openrouter as an engine package", edge: edge(pluginSdk, openrouter, `${SCOPE}/openrouter`) },
    { label: "the plugin SDK relative-importing an approved engine authoring file", edge: edge(pluginSdk, core, "../../packages/core/src/Authoring", { repoTarget: "packages/core/src/Authoring.ts" }) },
    { label: "an engine package importing an app", edge: edge(core, api, `${SCOPE}/api`) },
    { label: "the host composition package importing an app", edge: edge(host, cli, `${SCOPE}/cli`) },
    { label: "tooling importing an app", edge: edge(tooling, api, `${SCOPE}/api`) },
    { label: "tooling importing a concrete plugin", edge: edge(tooling, clock, `${SCOPE}/plugin-clock`) },
    { label: "a legacy plugin-lint in packages/ importing a concrete plugin", edge: edge(legacyLint, clock, `${SCOPE}/plugin-clock`) },
    { label: "an engine package importing a concrete plugin", edge: edge(core, clock, `${SCOPE}/plugin-clock`) },
    { label: "an engine package type-only importing a concrete plugin", edge: edge(core, clock, `${SCOPE}/plugin-clock`, { finding: { typeOnly: true } }) },
    { label: "an engine package importing an app with an overlapping folder name", edge: edge(core, otherApp, `${SCOPE}/app-e2e`) },
    { label: "an engine package importing a client SDK placed under apps/ by folder", edge: edge(core, legacyClientSdk, `${SCOPE}/client-sdk`) },
    { label: "tooling importing an app with an overlapping tooling folder name", edge: edge(toolingExtra, api, `${SCOPE}/api`) },
  ];

  test.each(negativeCases)("$label", ({ edge: current }) => {
    const actual = architectureDirection(current);
    expect(actual).toHaveLength(1);
    const [diagnostic] = actual;
    expect(diagnostic!.rule).toBe(ARCHITECTURE_DEPENDENCY_DIRECTION_RULE);
    expect(diagnostic!.rule).toBe("architecture-dependency-direction");
    expect(diagnostic!.file).toBe(`${current.from.dir}/${current.finding.file}`);
    expect(diagnostic!.line).toBe(current.finding.line);
    expect(diagnostic!.specifier).toBe(current.finding.specifier);
    expect(diagnostic!.form).toBe(current.finding.form);
    expect(diagnostic!.owner).toBe(current.target!.name);
    expect(diagnostic!.fix).toMatch(/\S/);
  });
});

describe("the architecture composition-root policy allows", () => {
  const positiveCases: readonly {
    readonly label: string;
    readonly edge: ArchitectureEdge;
  }[] = [
    { label: "a host plugin binding module", edge: edge(host, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/PluginBindings.ts" } }) },
    { label: "a host wave binding module", edge: edge(host, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/WaveNineBindings.ts" } }) },
    { label: "the host composition module", edge: edge(host, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/Host.ts" } }) },
    { label: "an API plugins module", edge: edge(api, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/Modules.ts" } }) },
    { label: "an API Bindings module", edge: edge(api, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/Bindings.ts" } }) },
    { label: "a UI integration Bindings module", edge: edge(app, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/features/council/CouncilBindings.ts" } }) },
    { label: "a UI integration Module component", edge: edge(app, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/features/board/TaskBoardModule.tsx" } }) },
    { label: "a UI modules registration file", edge: edge(app, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/modules/BundledModules.ts" } }) },
    { label: "a CLI command composition module", edge: edge(cli, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/commands/Ui.ts" } }) },
    { label: "a host non-composition file type-only importing a plugin", edge: edge(host, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/Env.ts", typeOnly: true } }) },
    { label: "an API non-composition file type-only importing a plugin", edge: edge(api, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/PluginData.ts", typeOnly: true } }) },
    { label: "an app component type-only importing plugin UI", edge: edge(app, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/features/chat/Composer.tsx", typeOnly: true } }) },
    { label: "a host non-composition file importing the plugin SDK", edge: edge(host, pluginSdk, `${SCOPE}/plugin-sdk`, { finding: { file: "src/Env.ts" } }) },
    { label: "an app component importing engine code", edge: edge(app, core, `${SCOPE}/core`, { finding: { file: "src/features/chat/Composer.tsx" } }) },
    { label: "a composition module importing an external package", edge: edge(host, null, "zod", { finding: { file: "src/PluginBindings.ts" } }) },
  ];

  test.each(positiveCases)("$label", ({ edge: current }) => {
    expect(architectureDirection(current)).toEqual([]);
  });
});

describe("the architecture composition-root policy rejects concrete plugin imports outside composition modules", () => {
  const negativeCases: readonly {
    readonly label: string;
    readonly edge: ArchitectureEdge;
  }[] = [
    { label: "a host integration file", edge: edge(host, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/Doctor.ts" } }) },
    { label: "a host environment file", edge: edge(host, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/Env.ts" } }) },
    { label: "a host barrel runtime re-export", edge: edge(host, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/index.ts", form: "export" } }) },
    { label: "a host automation helper", edge: edge(host, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/automation/CatalogueTools.ts" } }) },
    { label: "a host module whose name only starts with Host", edge: edge(host, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/Hostile.ts" } }) },
    { label: "a host module whose name only contains Bindings", edge: edge(host, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/PluginBindingsHelper.ts" } }) },
    { label: "a composition module outside src", edge: edge(host, clock, `${SCOPE}/plugin-clock`, { finding: { file: "scripts/Modules.ts" } }) },
    { label: "an API settings tool file", edge: edge(api, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/SettingsTools.ts" } }) },
    { label: "an API server entry", edge: edge(api, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/Serve.ts" } }) },
    { label: "an API consumer plugins file", edge: edge(api, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/ConsumerPlugins.ts" } }) },
    { label: "an API module whose name only starts with Modules", edge: edge(api, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/ModulesExtra.ts" } }) },
    { label: "an app chat component", edge: edge(app, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/features/chat/Composer.tsx" } }) },
    { label: "an app screen dynamic import", edge: edge(app, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/screens/chat/ChatScreen.tsx", form: "dynamic" } }) },
    { label: "an app boot file", edge: edge(app, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/Boot.tsx" } }) },
    { label: "an app lib Bindings module outside features/modules", edge: edge(app, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/lib/FooBindings.ts" } }) },
    { label: "an app script", edge: edge(app, clock, `${SCOPE}/plugin-clock`, { finding: { file: "scripts/PrepareManagedDesktop.ts" } }) },
    { label: "an app module whose name only starts with CouncilBindings", edge: edge(app, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/features/council/CouncilBindingsHelper.ts" } }) },
    { label: "a CLI entry file", edge: edge(cli, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/Main.ts" } }) },
    { label: "a CLI format helper", edge: edge(cli, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/Format.ts" } }) },
    { label: "a nested CLI command file outside direct commands", edge: edge(cli, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/commands/Nested/Foo.ts" } }) },
    { label: "an unrecognized composition root even in a Module file", edge: edge(unknownRoot, clock, `${SCOPE}/plugin-clock`, { finding: { file: "src/features/x/XModule.tsx" } }) },
  ];

  test.each(negativeCases)("$label", ({ edge: current }) => {
    const actual = architectureDirection(current);
    expect(actual).toHaveLength(1);
    const [diagnostic] = actual;
    expect(diagnostic!.rule).toBe(ARCHITECTURE_COMPOSITION_ROOT_RULE);
    expect(diagnostic!.rule).toBe("architecture-composition-root");
    expect(diagnostic!.file).toBe(`${current.from.dir}/${current.finding.file}`);
    expect(diagnostic!.line).toBe(current.finding.line);
    expect(diagnostic!.specifier).toBe(current.finding.specifier);
    expect(diagnostic!.form).toBe(current.finding.form);
    expect(diagnostic!.owner).toBe(current.target!.name);
    expect(diagnostic!.fix).toMatch(/composition module/);
  });
});

describe("architecture-direction diagnostics preserve the source contract", () => {
  test("a direction violation carries repo-relative file, line, form, owner and fix", () => {
    const current = edge(clientSdk, core, `${SCOPE}/core`, {
      finding: { file: "src/Net/Rest.ts", line: 12, form: "export", typeOnly: true },
      repoTarget: "packages/core/src/index.ts",
    });
    const [diagnostic] = architectureDirection(current);
    expect(diagnostic).toEqual({
      rule: "architecture-dependency-direction",
      file: `sdks/${HARNESS_NAME}-client-sdk/src/Net/Rest.ts`,
      line: 12,
      specifier: `${SCOPE}/core`,
      owner: `${SCOPE}/core`,
      fix: expect.stringMatching(/client SDK/),
      form: "export",
    });
  });

  test("a composition-root violation carries repo-relative file, line, form, owner and fix", () => {
    const current = edge(app, clock, `${SCOPE}/plugin-clock`, {
      finding: { file: "src/features/chat/Composer.tsx", line: 9, form: "dynamic" },
      repoTarget: "plugins/clock/src/index.ts",
    });
    const [diagnostic] = architectureDirection(current);
    expect(diagnostic).toEqual({
      rule: "architecture-composition-root",
      file: `apps/${HARNESS_NAME}-app/src/features/chat/Composer.tsx`,
      line: 9,
      specifier: `${SCOPE}/plugin-clock`,
      owner: `${SCOPE}/plugin-clock`,
      fix: expect.stringMatching(/composition module/),
      form: "dynamic",
    });
  });

  test("external, builtin and self edges never produce diagnostics", () => {
    expect(architectureDirection(edge(clientSdk, null, "node:path"))).toEqual([]);
    expect(architectureDirection(edge(clock, null, "zod"))).toEqual([]);
    expect(architectureDirection(edge(clock, clock, `${SCOPE}/plugin-clock`))).toEqual([]);
  });
});
