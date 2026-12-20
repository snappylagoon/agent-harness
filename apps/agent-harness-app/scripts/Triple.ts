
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

export function sidecarFileName(triple: string = targetTriple()): string {
  return `binaries/agent-harness-api-${triple}${triple.includes("windows") ? ".exe" : ""}`;
}
