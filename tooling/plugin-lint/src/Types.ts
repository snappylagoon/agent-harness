/**
 * Shared types for the plugin separation lint checker.
 *
 * `Scan.ts` emits one `Finding` per module reference it finds in a source tree;
 * the role-specific linters (`Plugin.ts`, `Engine.ts`, `Manifest.ts`) turn
 * findings into `Diagnostic`s, and `Artifact.ts` reports emitted-file problems
 * as `Diagnostic`s too. The two records are the only cross-file contract here.
 */

/** The syntactic form of a module reference. */
export type Form =
  | "import" //        import { a } from "m"  ·  import a from "m"  ·  import * as a from "m"
  | "side-effect" //   import "m"
  | "export" //        export { a } from "m"  ·  export * from "m"  ·  export * as a from "m"
  | "dynamic" //       import("m")  ·  await import("m")
  | "import-equals" // import a = require("m")
  | "require" //       require("m")
  | "import-type"; //  import("m").T  (a type-level dynamic import)

/** One lint violation found by a role-specific linter. */
export type Diagnostic = {
  /** The rule id, shared between the engine guard and standalone plugin CI. */
  readonly rule: string;
  /**
   * The offending file: relative to the scanned package root with forward
   * slashes (`src/index.ts`), or repo relative for engine diagnostics.
   */
  readonly file: string;
  /** The 1-based line of the offending reference. */
  readonly line: number;
  /** The module specifier as written; empty for a computed load. */
  readonly specifier: string;
  /** The resolved package `name` (the owner of the referenced module). */
  readonly owner: string;
  /** A concrete, actionable repair. */
  readonly fix: string;
  /** The {@link Form} of the reference, when it matters for the rule. */
  readonly form?: string;
};

/** How a bare or relative specifier resolution found its file. */
export type ResolutionOrigin = "node_modules" | "tsconfig-path" | "workspace" | "relative" | "absolute";

/** One module reference found in a source file. */
export type Finding = {
  /** Relative to the scanned package root with forward slashes (`src/index.ts`). */
  readonly file: string;
  /** The 1-based line of the reference. */
  readonly line: number;
  /** The module specifier as written; empty for a computed load. */
  readonly specifier: string;
  /** The {@link Form} of the reference. */
  readonly form: string;
  /** True when the reference is erased at runtime (`import type`, `export type`, `import("m").T`). */
  readonly typeOnly: boolean;
  /** True when the load is computed (a non-literal `import(...)` or `require(...)`). */
  readonly computed: boolean;
  /** The absolute real file the reference resolves to (forward slashes, on-disk casing). */
  readonly resolved?: string;
  /** The resolved package `name`; absent for builtins and references that do not resolve. */
  readonly owner?: string;
  /** The resolution route that produced `resolved`; absent when unresolved or a builtin. */
  readonly origin?: ResolutionOrigin;
};
