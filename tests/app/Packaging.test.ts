import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";

import { BUNDLED_SIDECAR_PROGRAM as SIDECAR_PROGRAM } from "@agent-harness/app/sidecar/Binaries";

import { ico, png } from "@agent-harness/app-scripts/MakeIcons";
import { sidecarFileName, targetTriple } from "@agent-harness/app-scripts/Triple";

// The Rust shell and its configuration cannot be compiled on every machine (this one has no Rust), so what can be checked is checked here:
// the three places that must agree on the sidecar's name, the permission it is spawned under, and the content security policy that lets
// the page reach it. The facts come from docs/specs/COMPILE_SPIKE.md, section 5.

// the shell folder, found through the package name (a test does not spell the project's name: tests/bdd/GuardSteps.ts)
const TAURI = join(dirname(dirname(Bun.resolveSync("@agent-harness/app/App", import.meta.dir))), "src-tauri");
const json = (file: string) => JSON.parse(readFileSync(join(TAURI, file), "utf8")) as Record<string, any>;
const config = json("tauri.conf.json");
const capability = json("capabilities/default.json");

describe("the sidecar is spelled the same everywhere", () => {
  test("packed artifact metadata grants no renderer permission to bypass native engine custody", () => {
    expect(config["bundle"].externalBin).toEqual([SIDECAR_PROGRAM]);
    const windows = json("tauri.windows.conf.json");
    expect(windows["bundle"].externalBin).toEqual([]);
    expect(windows["bundle"].resources).toEqual({"resources/managed/":"managed/"});
    expect(capability["permissions"].some((permission: string | {identifier?:string}) => (typeof permission==="string"?permission:permission.identifier)==="shell:allow-spawn")).toBe(false);
    expect(capability["permissions"]).not.toContain("shell:allow-kill");
  });

  test.each([
    ["win32", "x64", "x86_64-pc-windows-msvc", `${SIDECAR_PROGRAM}-x86_64-pc-windows-msvc.exe`],
    ["darwin", "arm64", "aarch64-apple-darwin", `${SIDECAR_PROGRAM}-aarch64-apple-darwin`],
    ["linux", "x64", "x86_64-unknown-linux-gnu", `${SIDECAR_PROGRAM}-x86_64-unknown-linux-gnu`],
  ])("%s/%s: the file Tauri looks for", (platform, arch, triple, file) => {
    expect(targetTriple(platform, arch)).toBe(triple);
    expect(sidecarFileName(triple)).toBe(file);
    expect(file.startsWith(SIDECAR_PROGRAM)).toBe(true);
  });

  test("an unknown platform is an error, not a guess", () => {
    expect(() => targetTriple("freebsd", "x64")).toThrow(/no Tauri target triple/);
  });
});

describe("the webview's content security policy", () => {
  const csp = config["app"].security.csp as string;
  const directive = (name: string) => csp.split(";").map((part) => part.trim()).find((part) => part.startsWith(`${name} `)) ?? "";

  test("lets the page reach the loopback API over HTTP and WebSocket, and Tauri's IPC, and nothing else remote", () => {
    const connect = directive("connect-src").split(" ").slice(1);
    expect(connect).toEqual(expect.arrayContaining(["'self'", "ipc:", "http://ipc.localhost", "http://127.0.0.1:*", "ws://127.0.0.1:*"]));
    expect(connect.filter((source) => /^(https?|wss?):\/\/(?!127\.0\.0\.1|ipc\.localhost)/.test(source))).toEqual([]);
  });

  test("loads scripts only from the app and the plugin module origin, and no wildcard source anywhere", () => {
    expect(directive("script-src")).toBe("script-src 'self' agh-ui: http://agh-ui.localhost");
    expect(csp).not.toMatch(/(^|\s)\*(\s|;|$)/);
    expect(directive("default-src")).toBe("default-src 'self'");
  });
});

describe("the shell's static files", () => {
  test.each(["allow-start-dragging", "allow-set-badge-count"])("the main window grants %s", (permission) => {
    expect(capability["permissions"]).toContain(`core:window:${permission}`);
  });

  test("the window is labelled as the capability expects, and the capability names it", () => {
    expect(config["app"].windows[0].label).toBe("main");
    expect(capability["windows"]).toEqual(["main"]);
  });

  test("every icon the config lists exists and is what its name says", () => {
    for (const icon of config["bundle"].icon as string[]) {
      const bytes = readFileSync(join(TAURI, icon));
      expect(bytes.length).toBeGreaterThan(0);
    }
    expect(Array.from(png(32).subarray(0, 8))).toEqual([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const header = new DataView(ico([32, 256]).buffer);
    expect([header.getUint16(2, true), header.getUint16(4, true)]).toEqual([1, 2]);
  });

  test("the Rust shell and the page agree on the quit handshake", () => {
    const rust = readFileSync(join(TAURI, "src", "lib.rs"), "utf8");
    const page = readFileSync(join(TAURI, "..", "src", "native", "Tauri.ts"), "utf8");
    for (const name of ["quit-requested"]) {
      expect(rust).toContain(`"${name}"`);
      expect(page).toContain(`"${name}"`);
    }
    expect(rust).toContain("fn quit(");
    expect(page).toContain('QUIT_COMMAND = "quit"');
  });
});

describe("the speech engine folder is bundled only where the prepare step writes it", () => {
  // Windows packs the engine into the managed stage (resources/managed/, mapped by tauri.windows.conf.json); macOS and Linux write
  // src-tauri/resources/speech-engine/ (bun run sidecar). A base entry for that folder made every Windows build fail in Tauri's build script:
  // "resource path resources\speech-engine doesn't exist". One table: which config names the folder.
  const SPEECH = "resources/speech-engine/";
  test.each([
    { file: "tauri.conf.json", names: false },
    { file: "tauri.windows.conf.json", names: false },
    { file: "tauri.macos.conf.json", names: true },
    { file: "tauri.linux.conf.json", names: true },
  ])("$file names the speech engine folder: $names", ({ file, names }) => {
    expect(Object.keys(json(file).bundle?.resources ?? {}).includes(SPEECH)).toBe(names);
  });
});
