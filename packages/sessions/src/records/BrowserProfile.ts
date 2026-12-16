import { BrowserAccessProfileMode, newId } from "@agent-harness/core";
import type { Init } from "./Init";

/**
 * A browser access profile (docs/BROWSER_PROFILES.md): a name, a description and domain patterns, read as an allow list or a deny
 * list. Host-wide: no tenant, no project. Never shown to the model: only the host applies it.
 */
export type BrowserProfileRecord = {
  /** A slug of the name (`browserProfileSlug`). */
  id: string;
  /** Unique, compared as written. */
  name: string;
  description: string;
  /** `allow_list` or `deny_list`. */
  mode: BrowserAccessProfileMode;
  /** Cleaned by the protocol's `parseBrowserProfilePatterns`: lowercase hosts, or `*.` plus a host. */
  patterns: readonly string[];
  createdAt: Date | null;
  updatedAt: Date | null;
};

export function newBrowserProfile(init: Init<BrowserProfileRecord, "id" | "name">): BrowserProfileRecord {
  return { description: "", mode: BrowserAccessProfileMode.DenyList, patterns: [], createdAt: null, updatedAt: null, ...init, id: init.id ?? newId() };
}
