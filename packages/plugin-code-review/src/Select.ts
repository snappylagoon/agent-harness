import { ExcludeReason, FileStatus } from "./Names";

export interface DiffFile {
  readonly path: string;
  readonly status: FileStatus;
  readonly size: number;
  readonly binary?: boolean;
}

export interface SelectOptions {
  readonly exclude?: readonly string[];
  readonly include?: readonly string[];
  readonly extensions?: readonly string[];
  readonly maxDiffBytes?: number;
}

export type Selection = { readonly selected: true } | { readonly selected: false; readonly reason: ExcludeReason };

export const DEFAULT_MAX_DIFF_BYTES = 200_000;

export const DEFAULT_EXTENSIONS: readonly string[] = [
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".go", ".py", ".rs", ".java", ".kt", ".kts", ".swift", ".c", ".h", ".cc", ".cpp", ".hpp", ".cs",
  ".rb", ".php", ".scala", ".sh", ".bash", ".ps1", ".sql", ".vue", ".svelte", ".lua", ".dart", ".m", ".mm", ".yaml", ".yml", ".toml", ".json",
];

const SECRET_PATTERNS: readonly string[] = [
  "**/.env", "**/.env.*", "**/*.pem", "**/*.key", "**/*.p12", "**/*.pfx", "**/id_rsa*", "**/id_ed25519*", "**/.ssh/**", "**/.aws/**", "**/.npmrc", "**/credentials*",
  "**/secrets/**", "**/*.secret", "**/*.keystore",
];

const DEFAULT_PATHS: readonly string[] = [
  "**/node_modules/**", "**/dist/**", "**/build/**", "**/vendor/**", "**/.git/**", "**/coverage/**", "**/*.min.js", "**/*.min.css", "**/*.map",
  "**/package-lock.json", "**/bun.lock", "**/yarn.lock", "**/pnpm-lock.yaml", "**/go.sum", "**/Cargo.lock", "**/*.generated.*", "**/__snapshots__/**",
];

const cache = new Map<string, RegExp>();

export function globToRegExp(glob: string): RegExp {
  const hit = cache.get(glob);
  if (hit !== undefined) return hit;
  let out = "";
  for (let i = 0; i < glob.length; i++) {
    const c = glob[i]!;
    if (c === "*") {
      if (glob[i + 1] === "*") {
        const slash = glob[i + 2] === "/";
        out += slash ? "(?:.*/)?" : ".*";
        i += slash ? 2 : 1;
      } else {
        out += "[^/]*";
      }
    } else if (c === "?") {
      out += "[^/]";
    } else {
      out += c.replace(/[.+^${}()|[\]\\]/g, "\\$&");
    }
  }
  const made = new RegExp(`^${out}$`, "i");
  cache.set(glob, made);
  return made;
}

const norm = (path: string): string => path.replaceAll("\\", "/").replace(/^\.?\//, "");
const matches = (globs: readonly string[], path: string): boolean => globs.some((glob) => globToRegExp(glob).test(path));
const extensionOf = (path: string): string => {
  const name = path.slice(path.lastIndexOf("/") + 1);
  const dot = name.lastIndexOf(".");
  return dot <= 0 ? "" : name.slice(dot).toLowerCase();
};
const NAMED_FILES: ReadonlySet<string> = new Set(["makefile", "dockerfile", "jenkinsfile", "rakefile"]);

export function selectFile(file: DiffFile, options: SelectOptions = {}): Selection {
  const path = norm(file.path);
  const no = (reason: ExcludeReason): Selection => ({ selected: false, reason });
  if (file.binary === true) return no(ExcludeReason.Binary);
  if (matches(SECRET_PATTERNS, path)) return no(ExcludeReason.SecretPath);
  if (matches(options.exclude ?? [], path)) return no(ExcludeReason.UserExclude);
  const included = matches(options.include ?? [], path);
  if (!included) {
    const ext = extensionOf(path);
    const allowed = options.extensions ?? DEFAULT_EXTENSIONS;
    const named = NAMED_FILES.has(path.slice(path.lastIndexOf("/") + 1).toLowerCase());
    if (!allowed.includes(ext) && !named) return no(ExcludeReason.UnsupportedExtension);
    if (matches(DEFAULT_PATHS, path)) return no(ExcludeReason.DefaultPath);
  }
  if (file.status === FileStatus.Deleted) return no(ExcludeReason.Deleted);
  if (file.size > (options.maxDiffBytes ?? DEFAULT_MAX_DIFF_BYTES)) return no(ExcludeReason.TooLarge);
  return { selected: true };
}
