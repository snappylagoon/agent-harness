import type { Row } from "./Row";

const profile = { id: "allowlist", name: "Allowlist", description: "docs only", mode: "allow_list", patterns: ["example.com", "*.docs.example.com"], revision: "abc123def456", created_at: null, updated_at: null };

export const ROWS: readonly Row[] = [
  { name: "browser-profiles ls", argv: ["browser-profiles", "ls"], script: { "browser_profiles.list": { items: [profile], nextCursor: null } }, method: "browser_profiles.list", params: {}, human: ["ID", "allowlist", "allow_list", "abc123def456"], json: { items: [{ id: "allowlist" }] } },
  { name: "browser-profiles get", argv: ["browser-profiles", "get", "allowlist"], script: { "browser_profiles.get": { profile } }, method: "browser_profiles.get", params: { profile_id: "allowlist" }, human: ["Allowlist (allowlist)", "allow_list", "*.docs.example.com"], json: { profile: { id: "allowlist" } } },
  { name: "browser-profiles put", argv: ["browser-profiles", "put", "Allowlist", "--mode", "allow_list", "--pattern", "example.com", "--description", "docs only"], script: { "browser_profiles.put": { profile } }, method: "browser_profiles.put", params: { name: "Allowlist", description: "docs only", mode: "allow_list", patterns: ["example.com"] }, human: ["saved allowlist", "2 pattern(s)"], json: { profile: { id: "allowlist" } } },
  { name: "browser-profiles delete", argv: ["browser-profiles", "delete", "allowlist", "--yes"], script: { "browser_profiles.delete": { removed: true } }, method: "browser_profiles.delete", params: { profile_id: "allowlist" }, human: ["removed allowlist"], json: { removed: true } },
];
