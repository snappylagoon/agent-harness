import { posix, win32 } from "node:path";

const NAME = /^[A-Za-z_][A-Za-z0-9_]*$/;

export type EnvSource = Readonly<Record<string, string | undefined>>;

export function envValue(source: EnvSource, name: string, platform: NodeJS.Platform): string | undefined {
  if (platform !== "win32") {
    return source[name];
  }
  const key = Object.keys(source).find((one) => one.toLowerCase() === name.toLowerCase());
  return key === undefined ? undefined : source[key];
}

export function buildEnv(options: {
  readonly parent: EnvSource;
  readonly platform: NodeJS.Platform;
  readonly pathDirs: readonly string[];
  readonly declared?: readonly string[];
  readonly extra?: Readonly<Record<string, string>>;
}): Record<string, string> {
  const { parent, platform } = options;
  const win = platform === "win32";
  const out: Record<string, string> = {};
  const copy = (name: string): void => {
    const value = envValue(parent, name, platform);
    if (value !== undefined) {
      out[name] = value;
    }
  };
  const systemRoot = envValue(parent, "SystemRoot", platform) ?? "C:\\Windows";
  if (win) {
    out.SystemRoot = systemRoot;
    copy("TEMP");
    copy("TMP");
  } else {
    copy("TMPDIR");
  }
  const system = win ? [win32.join(systemRoot, "System32"), systemRoot] : ["/usr/bin", "/bin"];
  out.PATH = [...options.pathDirs, ...system].join(win ? ";" : posix.delimiter);
  for (const name of options.declared ?? []) {
    if (NAME.test(name) && name.toUpperCase() !== "PATH") {
      copy(name);
    }
  }
  return { ...out, ...options.extra };
}
