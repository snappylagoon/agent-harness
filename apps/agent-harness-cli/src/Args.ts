// A small argument parser: `--name value`, `--name=value`, `-n value`, bundled nothing, `--` ends the flags. No dependency.

export type FlagKind = "boolean" | "string" | "number" | "list";

export type FlagSpec = {
  readonly name: string;
  readonly short?: string;
  readonly kind: FlagKind;
  readonly description: string;
  /** The value's name in help (`<id>`). */
  readonly value?: string;
};

/** A wrong command line: the program prints it with a hint and exits 2. */
export class UsageError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "UsageError";
  }
}

type FlagValue = string | number | boolean | string[];

export class Flags {
  constructor(private readonly values: ReadonlyMap<string, FlagValue>) {}

  has(name: string): boolean {
    return this.values.has(name);
  }

  bool(name: string): boolean {
    return this.values.get(name) === true;
  }

  string(name: string): string | undefined {
    const value = this.values.get(name);
    return typeof value === "string" ? value : undefined;
  }

  number(name: string): number | undefined {
    const value = this.values.get(name);
    return typeof value === "number" ? value : undefined;
  }

  list(name: string): string[] {
    const value = this.values.get(name);
    return Array.isArray(value) ? value : [];
  }

  /** What was given, by flag name (for tests). */
  toObject(): Record<string, FlagValue> {
    return Object.fromEntries(this.values);
  }
}

export type Parsed = { readonly positionals: string[]; readonly flags: Flags };

/** Parses `argv` against the flags a command accepts; an unknown flag, a missing value or a bad number is a `UsageError`. */
export function parseArgs(argv: readonly string[], specs: readonly FlagSpec[]): Parsed {
  const byName = new Map(specs.map((spec) => [spec.name, spec]));
  const byShort = new Map(specs.flatMap((spec) => (spec.short === undefined ? [] : [[spec.short, spec] as const])));
  const values = new Map<string, FlagValue>();
  const positionals: string[] = [];
  for (let index = 0; index < argv.length; index += 1) {
    const arg = argv[index]!;
    if (arg === "--") {
      positionals.push(...argv.slice(index + 1));
      break;
    }
    const isLong = arg.startsWith("--");
    if (!isLong && !(arg.startsWith("-") && arg.length === 2 && !/^-\d/.test(arg))) {
      positionals.push(arg);
      continue;
    }
    const equals = isLong ? arg.indexOf("=") : -1;
    const key = isLong ? arg.slice(2, equals === -1 ? undefined : equals) : arg.slice(1);
    const spec = isLong ? byName.get(key) : byShort.get(key);
    if (spec === undefined) {
      throw new UsageError(`unknown flag ${isLong ? `--${key}` : arg}`);
    }
    if (spec.kind === "boolean") {
      if (equals !== -1) {
        const word = arg.slice(equals + 1);
        if (word !== "true" && word !== "false") {
          throw new UsageError(`--${spec.name} takes no value (or true or false)`);
        }
        values.set(spec.name, word === "true");
      } else {
        values.set(spec.name, true);
      }
      continue;
    }
    let raw: string | undefined;
    if (equals !== -1) {
      raw = arg.slice(equals + 1);
    } else {
      const next = argv[index + 1];
      if (next === undefined || (next.startsWith("-") && !/^-\d/.test(next) && spec.kind !== "string")) {
        throw new UsageError(`--${spec.name} needs a value`);
      }
      raw = next;
      index += 1;
    }
    if (spec.kind === "number") {
      const parsed = Number(raw);
      if (raw.trim() === "" || !Number.isFinite(parsed)) {
        throw new UsageError(`--${spec.name} needs a number, got "${raw}"`);
      }
      values.set(spec.name, parsed);
    } else if (spec.kind === "list") {
      const current = values.get(spec.name);
      values.set(spec.name, [...(Array.isArray(current) ? current : []), raw]);
    } else {
      values.set(spec.name, raw);
    }
  }
  return { positionals, flags: new Flags(values) };
}
