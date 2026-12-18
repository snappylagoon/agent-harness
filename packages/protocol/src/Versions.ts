// The vocabulary of version history: what kinds of document are versioned and where a version came from. Wire strings, snake_case (AGENTS.md).

import { AUTOMATION_DOCUMENT_KIND } from "./Automation";
export const CONFIG_DOCUMENT_KINDS = ["agent", "prompt", "skill", "mcp_server", "ui_plugin", "browser_profile", "computer_profile"] as const;
export type ConfigDocumentKind = (typeof CONFIG_DOCUMENT_KINDS)[number];
export const isConfigDocumentKind = (value: unknown): value is ConfigDocumentKind => typeof value === "string" && CONFIG_DOCUMENT_KINDS.some((kind) => kind === value);
export const DOCUMENT_KINDS = [...CONFIG_DOCUMENT_KINDS, AUTOMATION_DOCUMENT_KIND] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

export const VERSION_SOURCES = ["app", "cli", "api", "import", "restore", "file", "tool", "system"] as const;
export type VersionSource = (typeof VERSION_SOURCES)[number];

export const isDocumentKind = (value: unknown): value is DocumentKind => typeof value === "string" && (DOCUMENT_KINDS as readonly string[]).includes(value);
export const isVersionSource = (value: unknown): value is VersionSource => typeof value === "string" && (VERSION_SOURCES as readonly string[]).includes(value);
