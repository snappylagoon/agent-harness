import { createHash } from "node:crypto";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

import { UI_SDK_COMPONENTS } from "./Components.ts";

export type BuildUiModuleOptions = {
  /** The module's entry file (a `.ts`/`.tsx`/`.js` path). */
  readonly entry: string;
  /** Where `module.js` (and `module.css`) are written. */
  readonly outDir: string;
};

export type BuildUiModuleResult =
  | { readonly ok: true; readonly jsPath: string; readonly cssPath?: string; readonly bytes: number; readonly hash: string }
  | { readonly ok: false; readonly problems: string[] };

const HOST = "globalThis.__AGENT_HARNESS_UI__";
const NAMESPACE = "agh-host";

/** Imports a module can never make, each with the teaching message of what to use instead. */
const FORBIDDEN: readonly { readonly filter: RegExp; readonly why: string }[] = [
  { filter: /^@agent-harness\/client-sdk(\/|$)/, why: "the client is not available in a UI module: use api.client, the scoped client the host gives your factory" },
  { filter: /^@tauri-apps\//, why: "not available in a UI module: use the api object the host gives your factory (api.navigate, api.toast, api.store)" },
  { filter: /^react-dom(\/|$)/, why: "not available in a UI module: the host renders it, so return an element or a component from your factory" },
  { filter: /^node:|^(fs|child_process|path|os)$/, why: "not available in a UI module: it runs in the browser, use the api object the host gives your factory" },
];

const isIdentifier = (name: string): boolean => /^[A-Za-z_$][\w$]*$/.test(name);

/** `export const <name> = HOST.<member>.<name>` for every key, plus a default export of the whole object. */
function shim(member: string, keys: readonly string[]): string {
  const lines = keys.filter((key) => key !== "default" && isIdentifier(key)).map((key) => `export const ${key} = ${HOST}.${member}.${key};`);
  return `${lines.join("\n")}\nexport default ${HOST}.${member};\n`;
}

/** The dev runtime's `jsxDEV(type, props, key, isStatic)` on top of the host's production `jsx`/`jsxs`. */
const JSX_DEV_SHIM = `export const Fragment = ${HOST}.jsxRuntime.Fragment;
export const jsxDEV = (type, props, key, isStatic) => (isStatic ? ${HOST}.jsxRuntime.jsxs : ${HOST}.jsxRuntime.jsx)(type, props, key);
`;

function sdkShim(): string {
  const names = UI_SDK_COMPONENTS.map((name) => `export const ${name} = ${HOST}.ui.${name};`).join("\n");
  return `${names}\nexport const defineUiModule = (factory) => factory;\n`;
}

async function hostPlugin(): Promise<Bun.BunPlugin> {
  const react = await import("react");
  const runtime = await import("react/jsx-runtime");
  const sources: Record<string, string> = {
    react: shim("react", Object.keys(react)),
    "react/jsx-runtime": shim("jsxRuntime", Object.keys(runtime)),
    "react/jsx-dev-runtime": JSX_DEV_SHIM,
    "@agent-harness/ui-sdk": sdkShim(),
  };
  return {
    name: "agh-ui-host",
    setup(build) {
      for (const { filter, why } of FORBIDDEN) {
        build.onResolve({ filter }, (args) => {
          throw new Error(`"${args.path}" is ${why}`);
        });
      }
      build.onResolve({ filter: /^(react|react\/jsx-runtime|react\/jsx-dev-runtime|@agent-harness\/ui-sdk)$/ }, (args) => ({
        path: args.path,
        namespace: NAMESPACE,
      }));
      build.onLoad({ filter: /.*/, namespace: NAMESPACE }, (args) => ({ contents: sources[args.path] ?? "", loader: "js" }));
    },
  };
}

const hashOf = (text: string | Uint8Array): string => createHash("sha256").update(text).digest("hex").slice(0, 16);

/**
 * Bundle a UI module against the host's React: `react`, the JSX runtimes and the SDK become reads of `__AGENT_HARNESS_UI__`, so
 * the bundle holds the plugin's own code only and shares the host's single React. Problems come back as strings, never thrown.
 */
export async function buildUiModule(options: BuildUiModuleOptions): Promise<BuildUiModuleResult> {
  let result: Bun.BuildOutput;
  try {
    result = await Bun.build({
      entrypoints: [options.entry],
      target: "browser",
      format: "esm",
      minify: false,
      sourcemap: "none",
      splitting: false,
      throw: false,
      plugins: [await hostPlugin()],
    });
  } catch (error) {
    return { ok: false, problems: [error instanceof Error ? error.message : String(error)] };
  }
  if (!result.success) {
    return { ok: false, problems: result.logs.filter((log) => log.level === "error").map(formatLog) };
  }
  const js = result.outputs.find((output) => output.kind === "entry-point");
  if (!js) {
    return { ok: false, problems: ["the build produced no module"] };
  }
  const text = await js.text();
  if (text.includes("__TAURI_INTERNALS__")) {
    return { ok: false, problems: ["the module reads window.__TAURI_INTERNALS__, the app's native bridge: a module has no native access, use the api object the host gives your factory"] };
  }
  mkdirSync(options.outDir, { recursive: true });
  const jsPath = join(options.outDir, "module.js");
  writeFileSync(jsPath, text);
  const css = result.outputs.find((output) => output.path.endsWith(".css"));
  let cssPath: string | undefined;
  if (css) {
    cssPath = join(options.outDir, "module.css");
    writeFileSync(cssPath, await css.text());
  }
  return { ok: true, jsPath, ...(cssPath ? { cssPath } : {}), bytes: Buffer.byteLength(text), hash: hashOf(text) };
}

function formatLog(log: Bun.BuildOutput["logs"][number]): string {
  const where = log.position ? `${log.position.file}:${log.position.line}` : "";
  return where ? `${where} ${log.message}` : log.message;
}
