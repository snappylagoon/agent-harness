import { ExcludeReason, FileStatus } from "./Names";

/** One file of the diff, as the caller sends it to `start`. */
export interface DiffFile {
  readonly path: string;
  readonly status: FileStatus;
  /** The bytes of the file's unified diff. */
  readonly size: number;
  readonly binary?: boolean;
}

export interface SelectOptions {
  /** Globs of files never reviewed. */
  readonly exclude?: readonly string[];
  /** Globs of files that skip the extension and default-path gates. */
  readonly include?: readonly string[];
  /** The extensions reviewed, with the dot (`.ts`). Left out: the built-in list. */
  readonly extensions?: readonly string[];
  /** A diff over this many bytes is not reviewed. */
  readonly maxDiffBytes?: number;
}

export type Selection = { readonly selected: true } | { readonly selected: false; readonly reason: ExcludeReason };

export const DEFAULT_MAX_DIFF_BYTES = 200_000;

export const DEFAULT_EXTENSIONS: readonly string[] = [
  ".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs", ".go", ".py", ".rs", ".java", ".kt", ".kts", ".swift", ".c", ".h", ".cc", ".cpp", ".hpp", ".cs",
  ".rb", ".php", ".scala", ".sh", ".bash", ".ps1", ".sql", ".vue", ".svelte", ".lua", ".dart", ".m", ".mm", ".yaml", ".yml", ".toml", ".json",
];

/** Paths that can hold secrets. An include rule never overrides these. */
const SECRET_PATTERNS: readonly string[] = [
  "**/.env", "**/.env.*", "**/*.pem", "**/*.key", "**/*.p12", "**/*.pfx", "**/id_rsa*", "**/id_ed25519*", "**/.ssh/**", "**/.aws/**", "**/.npmrc", "**/credentials*",
  "**/secrets/**", "**/*.secret", "**/*.keystore",
];

const DEFAULT_PATHS: readonly string[] = [
  "**/node_modules/**", "**/dist/**", "**/build/**", "**/vendor/**", "**/.git/**", "**/coverage/**", "**/*.min.js", "**/*.min.css", "**/*.map",
  "**/package-lock.json", "**/bun.lock", "**/yarn.lock", "**/pnpm-lock.yaml", "**/go.sum", "**/Cargo.lock", "**/*.generated.*", "**/__snapshots__/**",
];

const cache = new Map<string, RegExp>();

/** A glob as a regular expression: `**` crosses folders, `*` and `?` do not; case-blind; a `**` + `/` also matches no folder. */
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
/** Files with no extension that are still code. */
const NAMED_FILES: ReadonlySet<string> = new Set(["makefile", "dockerfile", "jenkinsfile", "rakefile"]);

/**
 * The gate ladder of ocr (`internal/agent/selection.go`), in its order: binary, secret path, user exclude, then (unless the
 * user includes the file) extension and default path, then deleted and too large. An include rule skips only the two gates
 * it names: a deleted file has nothing to review and a huge diff does not fit, whoever asks.
 */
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
