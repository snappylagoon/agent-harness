// The vocabulary of version history: what kinds of document are versioned and where a version came from. Wire strings, snake_case (AGENTS.md).

export const DOCUMENT_KINDS = ["agent", "prompt", "skill", "mcp_server", "ui_plugin"] as const;
export type DocumentKind = (typeof DOCUMENT_KINDS)[number];

export const VERSION_SOURCES = ["app", "cli", "api", "import", "restore", "file", "tool", "system"] as const;
export type VersionSource = (typeof VERSION_SOURCES)[number];

export const isDocumentKind = (value: unknown): value is DocumentKind => typeof value === "string" && (DOCUMENT_KINDS as readonly string[]).includes(value);
export const isVersionSource = (value: unknown): value is VersionSource => typeof value === "string" && (VERSION_SOURCES as readonly string[]).includes(value);
