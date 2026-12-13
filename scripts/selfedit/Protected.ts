/**
 * The paths a self-edit may not promote without the user (docs/specs/SELF_EDIT_CORE_PLAN.md, section 4). The list of the
 * `builtin:protected_paths` hook is reused (never copied); it holds `config/self-edit.policy.yaml` (S3.4) too. Pure.
 */
import { PROTECTED_PATHS } from "@agent-harness/host/BuiltinHooks";

/** The policy file of S3.4: protected through the hook list. */
export const POLICY_FILE: string = PROTECTED_PATHS.find((entry) => entry.endsWith("self-edit.policy.yaml")) ?? "";

export const PROTECTED_PATTERNS: readonly string[] = PROTECTED_PATHS;

function normal(path: string): string {
  return path.replaceAll("\\", "/").replace(/^\.\//, "").toLowerCase();
}

/** The paths (repo relative) that fall on a protected entry: a folder entry ends with `/`, another entry is a file. */
export function protectedTouched(paths: readonly string[]): string[] {
  return paths.filter((path) => {
    const one = normal(path);
    return PROTECTED_PATTERNS.some((entry) => (entry.endsWith("/") ? one.startsWith(entry) : one === entry));
  });
}
