import { afterAll, describe, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

import { ManifestRule, SDK_PACKAGE, lintManifest } from "../../packages/plugin-lint/src/Manifest";

// A valid standalone extracted Clock-shaped package: one id, two mountable entries,
// empty capabilities, a compatible SDK peer. Every file its exports point at exists.
const clock = (): Record<string, string> => ({
  "package.json": JSON.stringify({
    name: "@agent-harness/plugin-clock",
    version: "0.1.0",
    type: "module",
    exports: {
      ".": { types: "./src/index.ts", default: "./index.js" },
      "./System": { types: "./src/System.ts", default: "./System.js" },
      "./Manual": { types: "./src/Manual.ts", default: "./Manual.js" },
    },
    peerDependencies: { [SDK_PACKAGE]: "0.1.0" },
  }),
  "plugin.json": JSON.stringify({
    id: "clock",
    title: "Clock",
    description: "Tells agents the time.",
    version: "0.1.0",
    category: "other",
    experimental: false,
    capabilities: [],
    entries: {
      System: { name: "clock-system" },
      Manual: { name: "clock-manual" },
    },
  }),
  "index.js": "export {};\n",
  "System.js": "export {};\n",
  "Manual.js": "export {};\n",
  "src/index.ts": "export {};\n",
  "src/System.ts": "export {};\n",
  "src/Manual.ts": "export {};\n",
});

const made: string[] = [];
afterAll(() => {
  for (const dir of made) {
    rmSync(dir, { recursive: true, force: true });
  }
});

function write(files: Record<string, string>): string {
  const dir = mkdtempSync(join(tmpdir(), "lint-manifest-"));
  made.push(dir);
  for (const [name, content] of Object.entries(files)) {
    const full = join(dir, name);
    mkdirSync(dirname(full), { recursive: true });
    writeFileSync(full, content);
  }
  return dir;
}

type DiagnosticLike = { rule: string; file: string; specifier: string };

const summary = (diags: readonly DiagnosticLike[]): string[] =>
  diags.map((diagnostic) => `${diagnostic.rule}:${diagnostic.file}:${diagnostic.specifier}`).sort();

const setJson = (files: Record<string, string>, name: string, value: unknown): void => {
  files[name] = JSON.stringify(value);
};

describe("lintManifest accepts a standalone extracted package", () => {
  test("a valid multi-entry Clock-shaped package is clean", () => {
    expect(summary(lintManifest(write(clock()), "0.1.0", "0.1.0"))).toEqual([]);
  });

  test("the same Clock package under plugins/clock keeps its package-derived identity", () => {
    const files = Object.fromEntries(
      Object.entries(clock()).map(([name, content]) => [`plugins/clock/${name}`, content]),
    );
    const diagnostics = lintManifest(join(write(files), "plugins/clock"), "0.1.0", "0.1.0");
    expect(summary(diagnostics)).toEqual([]);
  });

  test("a single-entry package whose entry file exists is clean", () => {
    const files = clock();
    setJson(files, "plugin.json", {
      id: "clock",
      title: "Clock",
      description: "Tells agents the time.",
      version: "0.1.0",
      category: "other",
      experimental: false,
      capabilities: [],
      entry: "index.js",
    });
    expect(summary(lintManifest(write(files), "0.1.0", "0.1.0"))).toEqual([]);
  });

  test("a worker export whose target exists is clean", () => {
    const files = clock();
    const pkg = JSON.parse(files["package.json"]!) as Record<string, unknown>;
    (pkg.exports as Record<string, unknown>)["./Worker"] = "./Worker.js";
    files["Worker.js"] = "export {};\n";
    setJson(files, "package.json", pkg);
    expect(summary(lintManifest(write(files), "0.1.0", "0.1.0"))).toEqual([]);
  });

  test("a library-shaped package with no plugin.json and resolvable exports is clean", () => {
    const files = clock();
    delete files["plugin.json"];
    expect(summary(lintManifest(write(files), "0.1.0", "0.1.0"))).toEqual([]);
  });
});

describe("lintManifest reports the manifest policy", () => {
  type Case = {
    readonly label: string;
    readonly mutate: (files: Record<string, string>) => void;
    readonly host?: string;
    readonly sdk?: string;
    readonly expect: readonly string[];
  };

  const cases: readonly Case[] = [
    {
      label: "a manifest id that disagrees with the package name",
      mutate: (files) => {
        const manifest = JSON.parse(files["plugin.json"]!) as Record<string, unknown>;
        manifest.id = "clok";
        setJson(files, "plugin.json", manifest);
      },
      expect: ["identity-id:plugin.json:clok"],
    },
    {
      label: "a manifest version that disagrees with the package version",
      mutate: (files) => {
        const manifest = JSON.parse(files["plugin.json"]!) as Record<string, unknown>;
        manifest.version = "0.2.0";
        setJson(files, "plugin.json", manifest);
      },
      expect: ["identity-version:plugin.json:0.2.0"],
    },
    {
      label: "a workspace-protocol dependency",
      mutate: (files) => {
        const pkg = JSON.parse(files["package.json"]!) as Record<string, unknown>;
        pkg.dependencies = { "@agent-harness/core": "workspace:*" };
        setJson(files, "package.json", pkg);
      },
      expect: ["workspace-protocol:package.json:@agent-harness/core"],
    },
    {
      label: "a linked sibling dependency",
      mutate: (files) => {
        const pkg = JSON.parse(files["package.json"]!) as Record<string, unknown>;
        pkg.dependencies = { sibling: "file:../sibling" };
        setJson(files, "package.json", pkg);
      },
      expect: ["linked-sibling:package.json:sibling"],
    },
    {
      label: "the SDK declared as a dependency instead of a peer",
      mutate: (files) => {
        const pkg = JSON.parse(files["package.json"]!) as Record<string, unknown>;
        delete pkg.peerDependencies;
        pkg.dependencies = { [SDK_PACKAGE]: "0.1.0" };
        setJson(files, "package.json", pkg);
      },
      expect: [`sdk-dependency:package.json:${SDK_PACKAGE}`],
    },
    {
      label: "Cordis bundled as a dependency",
      mutate: (files) => {
        const pkg = JSON.parse(files["package.json"]!) as Record<string, unknown>;
        pkg.dependencies = { "@deepseek-ai/cordis": "4.1.0" };
        setJson(files, "package.json", pkg);
      },
      expect: ["cordis-dependency:package.json:@deepseek-ai/cordis"],
    },
    {
      label: "an SDK peer that does not accept the SDK version",
      mutate: (files) => {
        const pkg = JSON.parse(files["package.json"]!) as Record<string, unknown>;
        (pkg.peerDependencies as Record<string, unknown>)[SDK_PACKAGE] = "^0.2.0";
        setJson(files, "package.json", pkg);
      },
      sdk: "0.1.0",
      expect: [`sdk-peer-incompatible:package.json:^0.2.0`],
    },
    {
      label: "a top-level minimum host version the host is too old for",
      mutate: (files) => {
        const manifest = JSON.parse(files["plugin.json"]!) as Record<string, unknown>;
        manifest.min_host_version = "0.2.0";
        setJson(files, "plugin.json", manifest);
      },
      host: "0.1.0",
      expect: ["host-too-old:plugin.json:0.2.0"],
    },
    {
      label: "an entry minimum host version the host is too old for",
      mutate: (files) => {
        const manifest = JSON.parse(files["plugin.json"]!) as Record<string, unknown>;
        (manifest.entries as Record<string, unknown>).System = { name: "clock-system", min_host_version: "0.2.0" };
        setJson(files, "plugin.json", manifest);
      },
      host: "0.1.0",
      expect: ["host-too-old:plugin.json:System"],
    },
    {
      label: "both a single entry and multiple entries",
      mutate: (files) => {
        const manifest = JSON.parse(files["plugin.json"]!) as Record<string, unknown>;
        manifest.entry = "index.js";
        setJson(files, "plugin.json", manifest);
      },
      expect: ["role-mixed:plugin.json:entry"],
    },
    {
      label: "a multi-entry key with no matching public export",
      mutate: (files) => {
        const pkg = JSON.parse(files["package.json"]!) as Record<string, unknown>;
        const exports = pkg.exports as Record<string, unknown>;
        delete exports["./System"];
        setJson(files, "package.json", pkg);
      },
      expect: ["entry-export-missing:plugin.json:./System"],
    },
    {
      label: "an entry export whose runtime target file is missing",
      mutate: (files) => {
        delete files["System.js"];
      },
      expect: ["entry-export-unresolved:plugin.json:./System"],
    },
    {
      label: "a single entry whose file is missing",
      mutate: (files) => {
        const manifest = JSON.parse(files["plugin.json"]!) as Record<string, unknown>;
        delete manifest.entries;
        manifest.entry = "missing.js";
        setJson(files, "plugin.json", manifest);
      },
      expect: ["entry-unresolved:plugin.json:missing.js"],
    },
    {
      label: "a worker export whose target file is missing",
      mutate: (files) => {
        const pkg = JSON.parse(files["package.json"]!) as Record<string, unknown>;
        (pkg.exports as Record<string, unknown>)["./Worker"] = "./Worker.js";
        setJson(files, "package.json", pkg);
      },
      expect: ["worker-export-unresolved:package.json:./Worker"],
    },
    {
      label: "an unknown capability wire string",
      mutate: (files) => {
        const manifest = JSON.parse(files["plugin.json"]!) as Record<string, unknown>;
        manifest.capabilities = ["bogus"];
        setJson(files, "plugin.json", manifest);
      },
      expect: ["capability-invalid:plugin.json:capabilities[0]"],
    },
    {
      label: "a duplicated capability",
      mutate: (files) => {
        const manifest = JSON.parse(files["plugin.json"]!) as Record<string, unknown>;
        delete manifest.entries;
        manifest.capabilities = ["contribute_tools", "contribute_tools"];
        setJson(files, "plugin.json", manifest);
      },
      expect: ["capability-duplicate:plugin.json:contribute_tools"],
    },
    {
      label: "an entry capability missing from the top-level union",
      mutate: (files) => {
        const manifest = JSON.parse(files["plugin.json"]!) as Record<string, unknown>;
        (manifest.entries as Record<string, unknown>).System = { name: "clock-system", capabilities: ["contribute_tools"] };
        setJson(files, "plugin.json", manifest);
      },
      expect: ["capability-union:plugin.json:-contribute_tools"],
    },
    {
      label: "an unknown manifest field",
      mutate: (files) => {
        const manifest = JSON.parse(files["plugin.json"]!) as Record<string, unknown>;
        manifest.bogus_field = true;
        setJson(files, "plugin.json", manifest);
      },
      expect: ["manifest-invalid:plugin.json:bogus_field"],
    },
    {
      label: "an unparseable plugin.json",
      mutate: (files) => {
        files["plugin.json"] = "not json{";
      },
      expect: ["manifest-json:plugin.json:"],
    },
    {
      label: "a missing package.json",
      mutate: (files) => {
        delete files["package.json"];
      },
      expect: ["package-missing:package.json:package.json"],
    },
    {
      label: "an unparseable package.json",
      mutate: (files) => {
        files["package.json"] = "not json{";
      },
      expect: ["package-json:package.json:package.json"],
    },
    {
      label: "a package.json without a name",
      mutate: (files) => {
        const pkg = JSON.parse(files["package.json"]!) as Record<string, unknown>;
        delete pkg.name;
        setJson(files, "package.json", pkg);
      },
      expect: ["package-name:package.json:name"],
    },
    {
      label: "a package.json without a version",
      mutate: (files) => {
        const pkg = JSON.parse(files["package.json"]!) as Record<string, unknown>;
        delete pkg.version;
        setJson(files, "package.json", pkg);
      },
      expect: ["package-version:package.json:version"],
    },
  ];

  test.each(cases.map((entry) => [entry.label, entry] as const))("%s", (_label, entry) => {
    const files = clock();
    entry.mutate(files);
    const diagnostics = lintManifest(write(files), entry.host ?? "0.1.0", entry.sdk ?? "0.1.0");
    expect(summary(diagnostics)).toEqual([...entry.expect].sort());
  });
});

describe("the diagnostic contract", () => {
  test("a diagnostic reports rule, file, line, specifier, owner and fix", () => {
    const files = clock();
    const manifest = JSON.parse(files["plugin.json"]!) as Record<string, unknown>;
    manifest.id = "clok";
    setJson(files, "plugin.json", manifest);
    const diagnostics = lintManifest(write(files), "0.1.0", "0.1.0");
    expect(diagnostics).toEqual([
      {
        rule: ManifestRule.IdentityId,
        file: "plugin.json",
        line: 1,
        specifier: "clok",
        owner: "@agent-harness/plugin-clock",
        fix: 'the manifest id must equal the package id "clock"',
      },
    ]);
  });
});
