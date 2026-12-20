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
  allowHttpLoopback?: boolean;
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
  [0x00000000, 0x00ffffff],
  [0x0a000000, 0x0affffff],
  [0x64400000, 0x647fffff],
  [0x7f000000, 0x7fffffff],
  [0xa9fe0000, 0xa9feffff],
  [0xac100000, 0xac1fffff],
  [0xc0000000, 0xc00000ff],
  [0xc0000200, 0xc00002ff],
  [0xc0a80000, 0xc0a8ffff],
  [0xc6120000, 0xc613ffff],
  [0xc6336400, 0xc63364ff],
  [0xcb007100, 0xcb0071ff],
  [0xe0000000, 0xffffffff],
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
    return classifyV4(embedded(g(6), g(7)));
  }
  if (g(0) === 0x64 && g(1) === 0xff9b && groups.slice(2, 6).every((x) => x === 0)) {
    return classifyV4(embedded(g(6), g(7)));
  }
  if (groups.slice(0, 7).every((x) => x === 0)) {
    return g(7) === 1 ? "loopback" : "private";
  }
  if ((g(0) & 0xfe00) === 0xfc00 || (g(0) & 0xffc0) === 0xfe80 || (g(0) & 0xff00) === 0xff00) {
    return "private";
  }
  if (g(0) === 0x2001 && g(1) === 0xdb8) {
    return "private";
  }
  return "public";
}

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

export function guardedFetch(base: FetchLike, options: UrlGuardOptions = {}): FetchLike {
  return async (input, init) => {
    await assertPublicUrl(input, options);
    return await base(input, { ...init, redirect: "manual" });
  };
}
