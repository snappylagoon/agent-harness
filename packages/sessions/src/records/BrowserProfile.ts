import { BrowserAccessProfileMode, newId } from "@agent-harness/core";
import type { Init } from "./Init";

export type BrowserProfileRecord = {
  id: string;
  name: string;
  description: string;
  mode: BrowserAccessProfileMode;
  patterns: readonly string[];
  createdAt: Date | null;
  updatedAt: Date | null;
};

export function newBrowserProfile(init: Init<BrowserProfileRecord, "id" | "name">): BrowserProfileRecord {
  return { description: "", mode: BrowserAccessProfileMode.DenyList, patterns: [], createdAt: null, updatedAt: null, ...init, id: init.id ?? newId() };
}
