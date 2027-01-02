import { describe, expect, test } from "bun:test";

import { HARNESS_NAME } from "@agent-harness/core/Identity";
import { ARCHITECTURE_RUNTIME_RULE, architectureRuntime } from "@agent-harness/plugin-lint/ArchitectureRuntime";
import type { ArchitectureEdge } from "@agent-harness/plugin-lint/Architecture";
import type { PackageManifest, Role, WorkspacePackage } from "@agent-harness/plugin-lint/Engine";
import type { Finding } from "@agent-harness/plugin-lint/Types";

const SCOPE = `@${HARNESS_NAME}`;
const APP_DIR = `apps/${HARNESS_NAME}-app`;
const API_DIR = `apps/${HARNESS_NAME}-api`;
const CLI_DIR = `apps/${HARNESS_NAME}-cli`;
const CLIENT_SDK_DIR = `sdks/${HARNESS_NAME}-client-sdk`;
const UI_SDK_DIR = `sdks/${HARNESS_NAME}-ui-sdk`;
const PLUGIN_SDK_DIR = `sdks/${HARNESS_NAME}-plugin-sdk`;

const folderOf = (dir: string): string => dir.split("/").pop()!;

const pkg = (
  dir: string,
  manifest: PackageManifest = {},
  options: { readonly name?: string; readonly role?: Role } = {},
): WorkspacePackage => ({
  dir,
  folder: folderOf(dir),
  name: options.name ?? `${SCOPE}/${folderOf(dir)}`,
  role: options.role ?? "library",
  manifest,
});

const app = pkg(APP_DIR, {}, { name: `${SCOPE}/app`, role: "composition" });
const api = pkg(API_DIR, {}, { name: `${SCOPE}/api`, role: "composition" });
const cli = pkg(CLI_DIR, {}, { name: `${SCOPE}/cli`, role: "composition" });
const clientSdk = pkg(
  CLIENT_SDK_DIR,
  {
    exports: {
      ".": "./src/index.ts",
      "./testing": "./src/testing/index.ts",
      "./*": { repo: "./src/*.ts" },
    },
  },
  { name: `${SCOPE}/client-sdk` },
);
const uiSdk = pkg(
  UI_SDK_DIR,
  {
    exports: {
      ".": "./src/index.ts",
      "./Build": "./src/Build.ts",
      "./BuildCli": "./src/BuildCli.ts",
      "./Factory": "./src/Factory.ts",
      "./Components": "./src/Components.ts",
      "./Declarations": "./src/Declarations.ts",
      "./Template": "./src/Template.ts",
      "./*": { repo: "./src/*.ts" },
    },
  },
  { name: `${SCOPE}/ui-sdk` },
);
const core = pkg("packages/core", { exports: { ".": "./src/index.ts", "./*": { repo: "./src/*.ts" } } }, { name: `${SCOPE}/core` });
const protocol = pkg("packages/protocol", {}, { name: `${SCOPE}/protocol` });
const host = pkg("packages/host", {}, { name: `${SCOPE}/host`, role: "composition" });
const kernel = pkg("packages/core/kernel", {}, { name: `${SCOPE}/kernel` });
const helper = pkg("packages/helper", {}, { name: `${SCOPE}/helper` });
const plugin = pkg("plugins/council", {}, { name: `${SCOPE}/plugin-council`, role: "plugin" });
const pluginSdk = pkg(PLUGIN_SDK_DIR, {}, { name: `${SCOPE}/plugin-sdk` });
const pluginLint = pkg("tooling/plugin-lint", {}, { name: `${SCOPE}/plugin-lint` });

type EdgeOptions = {
  readonly line?: number;
  readonly form?: string;
  readonly typeOnly?: boolean;
  readonly computed?: boolean;
  readonly repoTarget?: string;
  readonly owner?: string;
  readonly resolved?: string;
};

const edge = (
  from: WorkspacePackage,
  target: WorkspacePackage | null,
  specifier: string,
  file: string,
  options: EdgeOptions = {},
): ArchitectureEdge => {
  const finding: Finding = {
    file,
    line: options.line ?? 1,
    specifier,
    form: options.form ?? "import",
    typeOnly: options.typeOnly ?? false,
    computed: options.computed ?? false,
    ...(options.owner === undefined ? {} : { owner: options.owner }),
    ...(options.resolved === undefined ? {} : { resolved: options.resolved }),
  };
  return {
    from,
    target,
    finding,
    ...(options.repoTarget === undefined ? {} : { repoTarget: options.repoTarget }),
  };
};

const repo = (dir: string, file: string): string => `${dir}/${file}`;

const summary = (diagnostics: readonly { readonly rule: string; readonly file: string; readonly line: number; readonly specifier: string; readonly form?: string; readonly owner: string }[]) =>
  diagnostics.map((d) => ({ rule: d.rule, file: d.file, line: d.line, specifier: d.specifier, form: d.form, owner: d.owner }));

describe("the architecture runtime-boundary policy allows", () => {
  const appMain = repo(APP_DIR, "src/main.tsx");
  const appBoot = repo(APP_DIR, "src/Boot.tsx");

  const positiveCases: readonly { readonly label: string; readonly edges: readonly ArchitectureEdge[] }[] = [
    {
      label: "a browser app -> client SDK -> protocol -> external dependency chain",
      edges: [
        edge(app, app, "./Boot", "src/main.tsx", { repoTarget: appBoot }),
        edge(app, clientSdk, `${SCOPE}/client-sdk`, "src/Boot.tsx", { repoTarget: repo(CLIENT_SDK_DIR, "src/index.ts") }),
        edge(clientSdk, protocol, `${SCOPE}/protocol`, "src/index.ts", { repoTarget: repo("packages/protocol", "src/index.ts") }),
        edge(protocol, null, "zod", "src/index.ts", { repoTarget: "node_modules/zod/index.js" }),
      ],
    },
    {
      label: "a type-only import of a Node builtin",
      edges: [edge(app, null, "node:fs", "src/main.tsx", { typeOnly: true })],
    },
    {
      label: "a type-only edge into a server-only package and its own imports",
      edges: [
        edge(app, host, `${SCOPE}/host`, "src/main.tsx", { typeOnly: true, repoTarget: repo("packages/host", "src/index.ts") }),
        edge(host, null, "node:fs", "src/index.ts"),
      ],
    },
    {
      label: "a type-only edge into the plugin SDK from a browser entry",
      edges: [
        edge(app, pluginSdk, `${SCOPE}/plugin-sdk`, "src/main.tsx", { typeOnly: true, repoTarget: repo(PLUGIN_SDK_DIR, "src/index.ts") }),
      ],
    },
    {
      label: "external scoped and unscoped packages whose bare names collide with internal identities",
      edges: [
        edge(app, null, "@tauri-apps/api/core", "src/native/Browser.ts", { owner: "@tauri-apps/api", repoTarget: "node_modules/@tauri-apps/api/core.js" }),
        edge(app, null, "@tauri-apps/api/event", "src/native/Tauri.ts", { form: "dynamic", owner: "@tauri-apps/api", repoTarget: "node_modules/@tauri-apps/api/event.js" }),
        edge(app, null, "@tauri-apps/plugin-dialog", "src/native/Tauri.ts", { owner: "@tauri-apps/plugin-dialog" }),
        edge(app, null, "@other/api", "src/native/Other.ts", { owner: "@other/api" }),
        edge(app, null, "@other/host", "src/native/Other.ts", { owner: "@other/host" }),
        edge(app, null, "@other/kernel", "src/native/Other.ts", { owner: "@other/kernel" }),
        edge(app, null, "@other/plugin-sdk", "src/native/Other.ts", { owner: "@other/plugin-sdk" }),
        edge(app, null, "api", "src/native/Other.ts"),
        edge(app, null, "host", "src/native/Other.ts"),
      ],
    },
    {
      label: "a type-only re-export chain into a file that imports node:fs",
      edges: [
        edge(clientSdk, clientSdk, "./ServerOnly", "src/index.ts", { typeOnly: true, form: "export", repoTarget: repo(CLIENT_SDK_DIR, "src/ServerOnly.ts") }),
        edge(clientSdk, null, "node:fs", "src/ServerOnly.ts"),
      ],
    },
    {
      label: "the UI SDK Bun build, CLI and declaration entries",
      edges: [
        edge(uiSdk, null, "node:crypto", "src/Build.ts"),
        edge(uiSdk, null, "node:fs", "src/BuildCli.ts"),
        edge(uiSdk, null, "node:path", "src/Declarations.ts"),
        edge(uiSdk, null, "node:path", "src/Template.ts"),
        edge(uiSdk, null, "node:fs", "src/Members.ts"),
        edge(uiSdk, null, "bun:test", "src/BuildCli.ts"),
      ],
    },
    {
      label: "browser-safe UI SDK entries with type-only SDK edges",
      edges: [
        edge(uiSdk, uiSdk, "./Factory", "src/index.ts", { repoTarget: repo(UI_SDK_DIR, "src/Factory.ts") }),
        edge(uiSdk, pluginSdk, `${SCOPE}/plugin-sdk`, "src/Factory.ts", { typeOnly: true, repoTarget: repo(PLUGIN_SDK_DIR, "src/index.ts") }),
      ],
    },
    {
      label: "app build, config and test entrypoints using Node builtins",
      edges: [
        edge(app, null, "node:fs", "scripts/PrepareSidecar.ts"),
        edge(app, null, "node:url", "vite.config.ts"),
        edge(app, null, "node:path", "DevPort.ts"),
        edge(app, null, "node:test", "src/main.test.ts"),
        edge(app, null, "node:fs", "tests/Boot.test.ts"),
      ],
    },
    {
      label: "server apps, the plugin SDK and lint tooling using Node builtins",
      edges: [
        edge(api, null, "node:fs", "src/bin.ts"),
        edge(cli, null, "node:fs", "src/bin.ts"),
        edge(host, null, "node:fs", "src/index.ts"),
        edge(kernel, null, "node:fs", "src/Boot.ts"),
        edge(pluginSdk, null, "node:fs", "src/index.ts"),
        edge(pluginLint, null, "node:fs", "src/Scan.ts"),
      ],
    },
    {
      label: "a browser-safe plugin UI entry reached from the app",
      edges: [
        edge(app, plugin, `${SCOPE}/plugin-council/Ui`, "src/main.tsx", { repoTarget: repo("plugins/council", "src/Ui.ts") }),
        edge(plugin, plugin, "./Config", "src/Ui.ts", { repoTarget: repo("plugins/council", "src/Config.ts") }),
        edge(plugin, pluginSdk, `${SCOPE}/plugin-sdk`, "src/Config.ts", { typeOnly: true, repoTarget: repo(PLUGIN_SDK_DIR, "src/index.ts") }),
        edge(plugin, null, "zod", "src/Config.ts", { repoTarget: "node_modules/zod/index.js" }),
      ],
    },
    {
      label: "a runtime cycle without boundary violations",
      edges: [
        edge(clientSdk, clientSdk, "./A", "src/index.ts", { repoTarget: repo(CLIENT_SDK_DIR, "src/A.ts") }),
        edge(clientSdk, clientSdk, "./B", "src/A.ts", { repoTarget: repo(CLIENT_SDK_DIR, "src/B.ts") }),
        edge(clientSdk, clientSdk, "./A", "src/B.ts", { repoTarget: repo(CLIENT_SDK_DIR, "src/A.ts") }),
      ],
    },
    {
      label: "an unresolved computed module load",
      edges: [edge(app, null, "", "src/main.tsx", { computed: true })],
    },
  ];

  test.each(positiveCases)("$label", ({ edges }) => {
    expect(architectureRuntime(edges)).toEqual([]);
  });

  test("the root file list stays attached to browser entries and not server tooling", () => {
    const diagnostics = architectureRuntime([
      edge(clientSdk, null, "node:fs", "src/Extras.ts"),
      edge(app, null, "node:fs", "src/main.tsx"),
    ]);
    expect(diagnostics.map((d) => d.file)).toEqual([appMain]);
  });
});

describe("the architecture runtime-boundary policy flags Node and Bun builtins", () => {
  const appMain = repo(APP_DIR, "src/main.tsx");
  const clientMain = repo(CLIENT_SDK_DIR, "src/index.ts");

  type BuiltinCase = {
    readonly label: string;
    readonly edge: ArchitectureEdge;
    readonly file: string;
    readonly line: number;
    readonly specifier: string;
    readonly form: string;
  };

  const builtinCases: readonly BuiltinCase[] = [
    {
      label: "a direct node: import from an app source entry",
      edge: edge(app, null, "node:fs", "src/main.tsx", { line: 3 }),
      file: appMain,
      line: 3,
      specifier: "node:fs",
      form: "import",
    },
    {
      label: "a bare Node builtin from an app source file",
      edge: edge(app, null, "path", "src/Bad.ts", { line: 5 }),
      file: repo(APP_DIR, "src/Bad.ts"),
      line: 5,
      specifier: "path",
      form: "import",
    },
    {
      label: "a dynamic bun: import from a client SDK export",
      edge: edge(clientSdk, null, "bun:sqlite", "src/index.ts", { form: "dynamic", line: 4 }),
      file: clientMain,
      line: 4,
      specifier: "bun:sqlite",
      form: "dynamic",
    },
    {
      label: "a re-exported node: import from a UI SDK browser entry",
      edge: edge(uiSdk, null, "node:fs/promises", "src/Factory.ts", { form: "export", line: 2 }),
      file: repo(UI_SDK_DIR, "src/Factory.ts"),
      line: 2,
      specifier: "node:fs/promises",
      form: "export",
    },
  ];

  test.each(builtinCases)("rejects $label", ({ edge: current, file, line, specifier, form }) => {
    const diagnostics = architectureRuntime([current]);
    expect(summary(diagnostics)).toEqual([
      {
        rule: ARCHITECTURE_RUNTIME_RULE,
        file,
        line,
        specifier,
        form,
        owner: specifier,
      },
    ]);
    expect(diagnostics[0]!.fix).toMatch(/\S/);
    expect(diagnostics[0]!.fix).toContain("trace: ");
    expect(diagnostics[0]!.fix).toContain(file);
    expect(diagnostics[0]!.fix).toContain(specifier);
  });

  test("follows re-exports and dynamic imports transitively with a useful trace", () => {
    const helperEntry = repo("packages/helper", "src/Entry.ts");
    const helperBad = repo("packages/helper", "src/Bad.ts");
    const diagnostics = architectureRuntime([
      edge(app, helper, `${SCOPE}/helper`, "src/main.tsx", { repoTarget: helperEntry }),
      edge(helper, helper, "./Bad", "src/Entry.ts", { form: "export", repoTarget: helperBad }),
      edge(helper, null, "node:crypto", "src/Bad.ts", { form: "dynamic", line: 7 }),
    ]);
    expect(summary(diagnostics)).toEqual([
      {
        rule: ARCHITECTURE_RUNTIME_RULE,
        file: helperBad,
        line: 7,
        specifier: "node:crypto",
        form: "dynamic",
        owner: "node:crypto",
      },
    ]);
    expect(diagnostics[0]!.fix).toContain(appMain);
    expect(diagnostics[0]!.fix).toContain(helperEntry);
    expect(diagnostics[0]!.fix).toContain(helperBad);
    expect(diagnostics[0]!.fix).toContain("node:crypto");
  });

  test("follows aliases through repo targets", () => {
    const bad = repo("packages/core", "src/Bad.ts");
    const diagnostics = architectureRuntime([
      edge(clientSdk, core, "@/Bad", "src/index.ts", { repoTarget: bad }),
      edge(core, null, "node:os", "src/Bad.ts", { line: 2 }),
    ]);
    expect(summary(diagnostics)).toEqual([
      {
        rule: ARCHITECTURE_RUNTIME_RULE,
        file: bad,
        line: 2,
        specifier: "node:os",
        form: "import",
        owner: "node:os",
      },
    ]);
    expect(diagnostics[0]!.fix).toContain(clientMain);
    expect(diagnostics[0]!.fix).toContain(bad);
  });

  test("visits a runtime cycle once and still reports its builtin", () => {
    const a = repo("packages/helper", "src/A.ts");
    const b = repo("packages/helper", "src/B.ts");
    const diagnostics = architectureRuntime([
      edge(app, helper, `${SCOPE}/helper`, "src/main.tsx", { repoTarget: a }),
      edge(helper, helper, "./B", "src/A.ts", { repoTarget: b }),
      edge(helper, helper, "./A", "src/B.ts", { repoTarget: a }),
      edge(helper, null, "node:worker_threads", "src/B.ts", { line: 9 }),
    ]);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]!.file).toBe(b);
    expect(diagnostics[0]!.specifier).toBe("node:worker_threads");
    expect(diagnostics[0]!.fix).toContain(a);
    expect(diagnostics[0]!.fix).toContain(b);
  });

  test("follows a browser app import of a Bun build entrypoint to its builtins", () => {
    const build = repo(UI_SDK_DIR, "src/Build.ts");
    const diagnostics = architectureRuntime([
      edge(app, uiSdk, `${SCOPE}/ui-sdk/Build`, "src/main.tsx", { repoTarget: build }),
      edge(uiSdk, null, "node:crypto", "src/Build.ts", { line: 1 }),
    ]);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]!.file).toBe(build);
    expect(diagnostics[0]!.specifier).toBe("node:crypto");
    expect(diagnostics[0]!.fix).toContain(appMain);
  });
});

describe("the architecture runtime-boundary policy flags server-only leakage", () => {
  const hostIndex = repo("packages/host", "src/index.ts");

  type ServerCase = {
    readonly label: string;
    readonly edges: readonly ArchitectureEdge[];
    readonly expected: {
      readonly file: string;
      readonly line: number;
      readonly specifier: string;
      readonly form: string;
      readonly owner: string;
      readonly trace: readonly string[];
    };
  };

  const serverCases: readonly ServerCase[] = [
    {
      label: "a direct server-only package import from the browser app",
      edges: [edge(app, host, `${SCOPE}/host`, "src/main.tsx", { line: 6, repoTarget: hostIndex })],
      expected: {
        file: repo(APP_DIR, "src/main.tsx"),
        line: 6,
        specifier: `${SCOPE}/host`,
        form: "import",
        owner: `${SCOPE}/host`,
        trace: [repo(APP_DIR, "src/main.tsx"), `${SCOPE}/host`],
      },
    },
    {
      label: "a dynamic import of the kernel from a client SDK export",
      edges: [edge(clientSdk, kernel, `${SCOPE}/kernel`, "src/index.ts", { form: "dynamic", line: 8, repoTarget: repo("packages/core/kernel", "src/index.ts") })],
      expected: {
        file: repo(CLIENT_SDK_DIR, "src/index.ts"),
        line: 8,
        specifier: `${SCOPE}/kernel`,
        form: "dynamic",
        owner: `${SCOPE}/kernel`,
        trace: [repo(CLIENT_SDK_DIR, "src/index.ts"), `${SCOPE}/kernel`],
      },
    },
    {
      label: "a runtime re-export of the plugin SDK from a UI SDK browser entry",
      edges: [edge(uiSdk, pluginSdk, `${SCOPE}/plugin-sdk`, "src/Factory.ts", { form: "export", line: 3, repoTarget: repo(PLUGIN_SDK_DIR, "src/index.ts") })],
      expected: {
        file: repo(UI_SDK_DIR, "src/Factory.ts"),
        line: 3,
        specifier: `${SCOPE}/plugin-sdk`,
        form: "export",
        owner: `${SCOPE}/plugin-sdk`,
        trace: [repo(UI_SDK_DIR, "src/Factory.ts"), `${SCOPE}/plugin-sdk`],
      },
    },
    {
      label: "a server-only package reached transitively through a helper",
      edges: [
        edge(app, helper, `${SCOPE}/helper`, "src/main.tsx", { repoTarget: repo("packages/helper", "src/Entry.ts") }),
        edge(helper, host, `${SCOPE}/host`, "src/Entry.ts", { line: 4, repoTarget: hostIndex }),
      ],
      expected: {
        file: repo("packages/helper", "src/Entry.ts"),
        line: 4,
        specifier: `${SCOPE}/host`,
        form: "import",
        owner: `${SCOPE}/host`,
        trace: [repo(APP_DIR, "src/main.tsx"), repo("packages/helper", "src/Entry.ts"), `${SCOPE}/host`],
      },
    },
    {
      label: "an unresolved server-only package specifier",
      edges: [edge(app, null, `${SCOPE}/host`, "src/main.tsx", { line: 2 })],
      expected: {
        file: repo(APP_DIR, "src/main.tsx"),
        line: 2,
        specifier: `${SCOPE}/host`,
        form: "import",
        owner: `${SCOPE}/host`,
        trace: [repo(APP_DIR, "src/main.tsx"), `${SCOPE}/host`],
      },
    },
    {
      label: "a server-only import from a plugin UI entry reached from the app",
      edges: [
        edge(app, plugin, `${SCOPE}/plugin-council/Ui`, "src/main.tsx", { repoTarget: repo("plugins/council", "src/Ui.ts") }),
        edge(plugin, pluginSdk, `${SCOPE}/plugin-sdk`, "src/Ui.ts", { line: 9, repoTarget: repo(PLUGIN_SDK_DIR, "src/index.ts") }),
      ],
      expected: {
        file: repo("plugins/council", "src/Ui.ts"),
        line: 9,
        specifier: `${SCOPE}/plugin-sdk`,
        form: "import",
        owner: `${SCOPE}/plugin-sdk`,
        trace: [repo(APP_DIR, "src/main.tsx"), repo("plugins/council", "src/Ui.ts"), `${SCOPE}/plugin-sdk`],
      },
    },
    {
      label: "a direct browser app runtime import of the plugin SDK",
      edges: [edge(app, pluginSdk, `${SCOPE}/plugin-sdk`, "src/main.tsx", { line: 5, repoTarget: repo(PLUGIN_SDK_DIR, "src/index.ts") })],
      expected: {
        file: repo(APP_DIR, "src/main.tsx"),
        line: 5,
        specifier: `${SCOPE}/plugin-sdk`,
        form: "import",
        owner: `${SCOPE}/plugin-sdk`,
        trace: [repo(APP_DIR, "src/main.tsx"), `${SCOPE}/plugin-sdk`],
      },
    },
    {
      label: "an unresolved engine plugin-sdk specifier from a client SDK export",
      edges: [edge(clientSdk, null, `${SCOPE}/plugin-sdk`, "src/index.ts", { line: 11 })],
      expected: {
        file: repo(CLIENT_SDK_DIR, "src/index.ts"),
        line: 11,
        specifier: `${SCOPE}/plugin-sdk`,
        form: "import",
        owner: `${SCOPE}/plugin-sdk`,
        trace: [repo(CLIENT_SDK_DIR, "src/index.ts"), `${SCOPE}/plugin-sdk`],
      },
    },
    {
      label: "a real external backend package imported by the browser app",
      edges: [edge(app, null, "@mikro-orm/core", "src/main.tsx", { line: 7, owner: "@mikro-orm/core", repoTarget: "node_modules/@mikro-orm/core/index.js" })],
      expected: {
        file: repo(APP_DIR, "src/main.tsx"),
        line: 7,
        specifier: "@mikro-orm/core",
        form: "import",
        owner: "@mikro-orm/core",
        trace: [repo(APP_DIR, "src/main.tsx"), "@mikro-orm/core"],
      },
    },
    {
      label: "a real external backend package dynamically imported by a client SDK export",
      edges: [edge(clientSdk, null, "@modelcontextprotocol/sdk/client/index.js", "src/index.ts", { form: "dynamic", line: 12, owner: "@modelcontextprotocol/sdk", repoTarget: "node_modules/@modelcontextprotocol/sdk/client/index.js" })],
      expected: {
        file: repo(CLIENT_SDK_DIR, "src/index.ts"),
        line: 12,
        specifier: "@modelcontextprotocol/sdk/client/index.js",
        form: "dynamic",
        owner: "@modelcontextprotocol/sdk",
        trace: [repo(CLIENT_SDK_DIR, "src/index.ts"), "@modelcontextprotocol/sdk"],
      },
    },
    {
      label: "a real external backend package re-exported by a UI SDK browser entry",
      edges: [edge(uiSdk, null, "better-sqlite3", "src/Factory.ts", { form: "export", line: 8, owner: "better-sqlite3", repoTarget: "node_modules/better-sqlite3/lib/index.js" })],
      expected: {
        file: repo(UI_SDK_DIR, "src/Factory.ts"),
        line: 8,
        specifier: "better-sqlite3",
        form: "export",
        owner: "better-sqlite3",
        trace: [repo(UI_SDK_DIR, "src/Factory.ts"), "better-sqlite3"],
      },
    },
  ];

  test.each(serverCases)("rejects $label", ({ edges, expected }) => {
    const diagnostics = architectureRuntime(edges);
    expect(summary(diagnostics)).toEqual([
      {
        rule: ARCHITECTURE_RUNTIME_RULE,
        file: expected.file,
        line: expected.line,
        specifier: expected.specifier,
        form: expected.form,
        owner: expected.owner,
      },
    ]);
    const fix = diagnostics[0]!.fix;
    expect(fix).toMatch(/server-only/);
    expect(fix).toContain("trace: ");
    expect(fix).toContain(expected.trace.join(" -> "));
  });

  test("a server-only crossing stops the browser trace at the boundary", () => {
    const diagnostics = architectureRuntime([
      edge(app, host, `${SCOPE}/host`, "src/main.tsx", { repoTarget: hostIndex }),
      edge(host, null, "node:fs", "src/index.ts", { line: 2 }),
      edge(host, kernel, `${SCOPE}/kernel`, "src/index.ts", { line: 3, repoTarget: repo("packages/core/kernel", "src/index.ts") }),
    ]);
    expect(diagnostics).toHaveLength(1);
    expect(diagnostics[0]!.file).toBe(repo(APP_DIR, "src/main.tsx"));
    expect(diagnostics[0]!.specifier).toBe(`${SCOPE}/host`);
  });

  test("a browser app import of a server app is flagged as a server-only dependency", () => {
    const apiIndex = repo(API_DIR, "src/index.ts");
    const diagnostics = architectureRuntime([
      edge(app, api, `${SCOPE}/api`, "src/main.tsx", { repoTarget: apiIndex }),
      edge(api, null, "node:fs", "src/index.ts"),
    ]);
    expect(diagnostics).toHaveLength(1);
    expect(summary(diagnostics)[0]).toMatchObject({
      file: repo(APP_DIR, "src/main.tsx"),
      specifier: `${SCOPE}/api`,
      owner: `${SCOPE}/api`,
    });
  });
});
