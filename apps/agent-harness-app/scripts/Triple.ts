// The target triple Tauri puts in a sidecar's file name: `binaries/agent-harness-api-<triple>[.exe]` (docs/specs/COMPILE_SPIKE.md, section 5).
// `rustc --print host-tuple` says it on a machine with Rust; this is the same answer for the platforms the app builds for, so the sidecar
// can be prepared on a machine without Rust (this one).

const TRIPLES: Readonly<Record<string, string>> = {
  "win32/x64": "x86_64-pc-windows-msvc",
  "win32/arm64": "aarch64-pc-windows-msvc",
  "darwin/arm64": "aarch64-apple-darwin",
  "darwin/x64": "x86_64-apple-darwin",
  "linux/x64": "x86_64-unknown-linux-gnu",
  "linux/arm64": "aarch64-unknown-linux-gnu",
};

export function targetTriple(platform: string = process.platform, arch: string = process.arch): string {
  const triple = TRIPLES[`${platform}/${arch}`];
  if (triple === undefined) {
    throw new Error(`no Tauri target triple known for ${platform}/${arch}`);
  }
  return triple;
}

/** The file Tauri looks for, relative to `src-tauri`. */
export function sidecarFileName(triple: string = targetTriple()): string {
  return `binaries/agent-harness-api-${triple}${triple.includes("windows") ? ".exe" : ""}`;
}
