import { extname } from "node:path";

export const SKIPPED: ReadonlySet<string> = new Set([".git", ".venv", "node_modules", "__pycache__", ".ruff_cache", ".pytest_cache"]);
const SECRET_FOLDERS: ReadonlySet<string> = new Set([".git", ".ssh", ".aws", ".gnupg", ".kube", ".docker"]);
const SECRET_NAMES: ReadonlySet<string> = new Set([
  ".netrc",
  ".npmrc",
  ".pgpass",
  ".pypirc",
  ".git-credentials",
  "credentials",
  "secrets.json",
  "secrets.yaml",
  "secrets.yml",
]);
const SECRET_SUFFIXES: ReadonlySet<string> = new Set([".pem", ".key", ".p8", ".p12", ".pfx", ".kdbx", ".tfstate", ".tfvars"]);
const SSH_KEY = /^id_(rsa|dsa|ecdsa|ed25519)(\.pub)?$/;

export function holdsSecrets(relativePath: string): boolean {
  const parts = relativePath.split("/").filter((part) => part !== "");
  const name = (parts[parts.length - 1] ?? "").toLowerCase();
  return (
    parts.some((part) => SECRET_FOLDERS.has(part.toLowerCase())) ||
    name.startsWith(".env") ||
    SECRET_NAMES.has(name) ||
    SECRET_SUFFIXES.has(extname(name).toLowerCase()) ||
    SSH_KEY.test(name)
  );
}

export const SEARCH_SKIPPED: ReadonlySet<string> = new Set([...SKIPPED, "bin", "obj", "dist"]);
