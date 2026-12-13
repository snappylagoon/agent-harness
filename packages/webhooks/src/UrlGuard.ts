/**
 * The SSRF guard for outbound webhook URLs. A URL passes when it is https (http only to loopback, and only when the
 * `allowHttpLoopback` option is set), has no user info, and EVERY address its host resolves to is public.
 *
 * Bun's `fetch` cannot pin the connection to the address that was checked, so the check is repeated at send time
 * (`guardedFetch` re-resolves immediately before connecting) and redirects are refused. A DNS answer that changes
 * between the check and the connect remains a small window; the repeat keeps it short.
 */
import { lookup } from "node:dns/promises";

export const UrlGuardCode = {
  InvalidUrl: "invalid_url",
  Scheme: "scheme_not_allowed",
  UserInfo: "userinfo_not_allowed",
  PrivateAddress: "private_address",
  ResolveFailed: "resolve_failed",
} as const;
export type UrlGuardCode = (typeof UrlGuardCode)[keyof typeof UrlGuardCode];

export class UrlGuardError extends Error {
  constructor(
    readonly code: UrlGuardCode,
    message: string,
  ) {
    super(message);
    this.name = "UrlGuardError";
  }
}

export type Resolver = (hostname: string) => Promise<string[]>;

export type UrlGuardOptions = {
  /** Allow `http:` and loopback addresses (127/8, ::1) for a URL whose every address is loopback. Default false. */
  allowHttpLoopback?: boolean;
  /** Default: the system resolver (all addresses). */
  resolver?: Resolver;
};

export const systemResolver: Resolver = async (hostname) => (await lookup(hostname, { all: true })).map((entry) => entry.address);

type Range4 = [number, number];

function parseIPv4(text: string): number[] | null {
  const parts = text.split(".");
  if (parts.length !== 4) {
    return null;
  }
  const bytes = parts.map((part) => (/^\d{1,3}$/.test(part) ? Number(part) : Number.NaN));
  return bytes.every((byte) => byte >= 0 && byte <= 255) ? bytes : null;
}

/** Eight 16-bit groups, or null when the text is not an IPv6 address. */
function parseIPv6(text: string): number[] | null {
  let work = text;
  const lastColon = work.lastIndexOf(":");
  const tail = work.slice(lastColon + 1);
  if (tail.includes(".")) {
    const v4 = parseIPv4(tail);
    if (!v4) {
      return null;
    }
    const hi = (((v4[0] ?? 0) << 8) | (v4[1] ?? 0)).toString(16);
    const lo = (((v4[2] ?? 0) << 8) | (v4[3] ?? 0)).toString(16);
    work = `${work.slice(0, lastColon + 1)}${hi}:${lo}`;
  }
  const halves = work.split("::");
  if (halves.length > 2) {
    return null;
  }
  const toGroups = (part: string): number[] | null => {
    if (part === "") {
      return [];
    }
    const groups = part.split(":").map((g) => (/^[0-9a-f]{1,4}$/i.test(g) ? parseInt(g, 16) : Number.NaN));
    return groups.some(Number.isNaN) ? null : groups;
  };
  const head = toGroups(halves[0] ?? "");
  const rest = halves.length === 2 ? toGroups(halves[1] ?? "") : [];
  if (!head || !rest) {
    return null;
  }
  if (halves.length === 1) {
    return head.length === 8 ? head : null;
  }
  const fill = 8 - head.length - rest.length;
  return fill < 1 ? null : [...head, ...new Array<number>(fill).fill(0), ...rest];
}

const V4_RESERVED: Range4[] = [
  [0x00000000, 0x00ffffff], // 0/8
  [0x0a000000, 0x0affffff], // 10/8
  [0x64400000, 0x647fffff], // 100.64/10
  [0x7f000000, 0x7fffffff], // 127/8
  [0xa9fe0000, 0xa9feffff], // 169.254/16 (metadata)
  [0xac100000, 0xac1fffff], // 172.16/12
  [0xc0000000, 0xc00000ff], // 192.0.0/24
  [0xc0000200, 0xc00002ff], // 192.0.2/24
  [0xc0a80000, 0xc0a8ffff], // 192.168/16
  [0xc6120000, 0xc613ffff], // 198.18/15
  [0xc6336400, 0xc63364ff], // 198.51.100/24
  [0xcb007100, 0xcb0071ff], // 203.0.113/24
  [0xe0000000, 0xffffffff], // multicast, reserved, broadcast
];

function v4Number(bytes: number[]): number {
  return (((bytes[0] ?? 0) * 256 + (bytes[1] ?? 0)) * 256 + (bytes[2] ?? 0)) * 256 + (bytes[3] ?? 0);
}

type Kind = "public" | "loopback" | "private";

function classifyV4(bytes: number[]): Kind {
  if (bytes[0] === 127) {
    return "loopback";
  }
  const n = v4Number(bytes);
  return V4_RESERVED.some(([from, to]) => n >= from && n <= to) ? "private" : "public";
}

function classifyV6(groups: number[]): Kind {
  const g = (i: number): number => groups[i] ?? 0;
  const embedded = (hi: number, lo: number): number[] => [hi >> 8, hi & 255, lo >> 8, lo & 255];
  const leadingZero = groups.slice(0, 5).every((x) => x === 0);
  if (leadingZero && g(5) === 0xffff) {
    return classifyV4(embedded(g(6), g(7))); // ::ffff:a.b.c.d
  }
  if (g(0) === 0x64 && g(1) === 0xff9b && groups.slice(2, 6).every((x) => x === 0)) {
    return classifyV4(embedded(g(6), g(7))); // NAT64 64:ff9b::/96
  }
  if (groups.slice(0, 7).every((x) => x === 0)) {
    return g(7) === 1 ? "loopback" : "private"; // ::1 and ::
  }
  if ((g(0) & 0xfe00) === 0xfc00 || (g(0) & 0xffc0) === 0xfe80 || (g(0) & 0xff00) === 0xff00) {
    return "private"; // fc00::/7 (incl. fd00:ec2::254), fe80::/10, ff00::/8
  }
  if (g(0) === 0x2001 && g(1) === 0xdb8) {
    return "private"; // documentation
  }
  return "public";
}

/** Classifies a literal address; an unparsable one is refused as private. */
export function classifyAddress(address: string): Kind {
  const bare = address.replace(/^\[|\]$/g, "").split("%")[0] ?? "";
  const v4 = parseIPv4(bare);
  if (v4) {
    return classifyV4(v4);
  }
  const v6 = parseIPv6(bare.toLowerCase());
  return v6 ? classifyV6(v6) : "private";
}

export type CheckedUrl = { url: URL; addresses: string[] };

/**
 * Throws a `UrlGuardError` unless the URL is allowed. The WHATWG URL parser already turns decimal, hex and octal
 * host spellings (`2130706433`, `0x7f.1`, `0177.0.0.1`) into dotted form, so the checks run on the normalised host.
 */
export async function assertPublicUrl(input: string, options: UrlGuardOptions = {}): Promise<CheckedUrl> {
  let url: URL;
  try {
    url = new URL(input);
  } catch {
    throw new UrlGuardError(UrlGuardCode.InvalidUrl, "the URL is not valid");
  }
  if (url.protocol !== "https:" && url.protocol !== "http:") {
    throw new UrlGuardError(UrlGuardCode.Scheme, "only https URLs are allowed");
  }
  if (url.username !== "" || url.password !== "") {
    throw new UrlGuardError(UrlGuardCode.UserInfo, "a URL with user info is not allowed");
  }
  const host = url.hostname.replace(/^\[|\]$/g, "");
  const isLiteral = parseIPv4(host) !== null || host.includes(":");
  let addresses: string[];
  if (isLiteral) {
    addresses = [host];
  } else {
    try {
      addresses = await (options.resolver ?? systemResolver)(host);
    } catch {
      throw new UrlGuardError(UrlGuardCode.ResolveFailed, "the host did not resolve");
    }
    if (addresses.length === 0) {
      throw new UrlGuardError(UrlGuardCode.ResolveFailed, "the host did not resolve");
    }
  }
  const kinds = addresses.map(classifyAddress);
  const allLoopback = kinds.every((kind) => kind === "loopback");
  if (kinds.some((kind) => kind === "private") || (kinds.includes("loopback") && !(allLoopback && options.allowHttpLoopback))) {
    throw new UrlGuardError(UrlGuardCode.PrivateAddress, "the host resolves to a private address");
  }
  if (url.protocol === "http:" && !(allLoopback && options.allowHttpLoopback)) {
    throw new UrlGuardError(UrlGuardCode.Scheme, "only https URLs are allowed");
  }
  return { url, addresses };
}

export type FetchLike = (input: string, init?: RequestInit) => Promise<Response>;

/** A fetch that re-resolves and re-checks the host immediately before connecting, and never follows redirects. */
export function guardedFetch(base: FetchLike, options: UrlGuardOptions = {}): FetchLike {
  return async (input, init) => {
    await assertPublicUrl(input, options);
    return await base(input, { ...init, redirect: "manual" });
  };
}
