import { PROTECTED_PATHS } from "@agent-harness/host/BuiltinHooks";

export const POLICY_FILE: string = PROTECTED_PATHS.find((entry) => entry.endsWith("self-edit.policy.yaml")) ?? "";

export const PROTECTED_PATTERNS: readonly string[] = PROTECTED_PATHS;

function normal(path: string): string {
  return path.replaceAll("\\", "/").replace(/^\.\//, "").toLowerCase();
}

export function protectedTouched(paths: readonly string[]): string[] {
  return paths.filter((path) => {
    const one = normal(path);
    return PROTECTED_PATTERNS.some((entry) => (entry.endsWith("/") ? one.startsWith(entry) : one === entry));
  });
}
