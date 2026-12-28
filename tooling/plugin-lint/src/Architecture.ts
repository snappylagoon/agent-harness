/**
 * Shared contract for the additive repository architecture lint.
 *
 * The collector in this module turns the scan findings of every workspace
 * package (all five workspace roots) into `ArchitectureEdge`s once. Policy
 * modules in this directory receive edges or edge lists and return
 * `Diagnostic[]`; they import types only from this file and never rescan or
 * mutate the checkout.
 */

import type { WorkspacePackage } from "./Engine";
import type { Diagnostic, Finding } from "./Types";

/** One resolved module reference between a source workspace package and its target. */
export type ArchitectureEdge = {
  /** The workspace package that holds the source file. */
  readonly from: WorkspacePackage;
  /** The workspace package that owns the target; null for external, builtin or unowned files. */
  readonly target: WorkspacePackage | null;
  /** The scanner finding, with a package-relative `file`. */
  readonly finding: Finding;
  /** The resolved target file relative to the repository root, when it resolves inside the repository. */
  readonly repoTarget?: string;
};

export type { Diagnostic, Finding, WorkspacePackage };
