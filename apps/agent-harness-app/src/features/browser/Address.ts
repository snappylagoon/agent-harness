import { LocalUrlReason, localUrl } from "@agent-harness/protocol/LocalUrl";


export const AddressReason = { ...LocalUrlReason, Empty: "empty" } as const;
export type AddressReason = (typeof AddressReason)[keyof typeof AddressReason];

export type AddressResult =
  | { readonly ok: true; readonly url: string }
  | { readonly ok: false; readonly reason: AddressReason; readonly external: string | null };

const BARE_PORT = /^:?(\d{1,5})(\/.*)?$/;
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

function candidateOf(text: string): string {
  const port = BARE_PORT.exec(text);
  if (port !== null) {
    return `http://localhost:${port[1]}${port[2] ?? ""}`;
  }
  return HAS_SCHEME.test(text) ? text : `http://${text}`;
}

const externalOf = (candidate: string): string | null => {
  try {
    const url = new URL(candidate);
    return url.protocol === "http:" || url.protocol === "https:" ? url.href : null;
  } catch {
    return null;
  }
};

export function normalizeAddress(text: string, extraHosts: readonly string[] = []): AddressResult {
  const trimmed = text.trim();
  if (trimmed === "") {
    return { ok: false, reason: AddressReason.Empty, external: null };
  }
  const candidate = candidateOf(trimmed);
  const checked = localUrl(candidate, extraHosts);
  if (checked.ok) {
    return { ok: true, url: checked.url.href };
  }
  return { ok: false, reason: checked.reason, external: checked.reason === LocalUrlReason.HasCredentials ? null : externalOf(candidate) };
}

const REASON_TEXT: Readonly<Record<AddressReason, string>> = {
  [AddressReason.Empty]: "Type an address",
  [AddressReason.NotAUrl]: "That is not an address",
  [AddressReason.SchemeNotHttp]: "Only http://127.0.0.1 and http://localhost addresses open here",
  [AddressReason.HostNotLocal]: "Only http://127.0.0.1 and http://localhost addresses open here",
  [AddressReason.HasCredentials]: "An address with a user name or password does not open here",
};
export const reasonText = (reason: AddressReason): string => REASON_TEXT[reason];


export const HISTORY_MAX = 50;
export type AddressHistory = { readonly entries: readonly string[]; readonly index: number };

export const emptyHistory = (): AddressHistory => ({ entries: [], index: -1 });
export const historyOf = (url: string | undefined): AddressHistory => (url === undefined || url === "" ? emptyHistory() : { entries: [url], index: 0 });
export const currentOf = (history: AddressHistory): string | null => history.entries[history.index] ?? null;

export function pushAddress(history: AddressHistory, url: string): AddressHistory {
  if (currentOf(history) === url) {
    return history;
  }
  const entries = [...history.entries.slice(0, history.index + 1), url].slice(-HISTORY_MAX);
  return { entries, index: entries.length - 1 };
}
export const canBack = (history: AddressHistory): boolean => history.index > 0;
export const canForward = (history: AddressHistory): boolean => history.index >= 0 && history.index < history.entries.length - 1;
export const goBack = (history: AddressHistory): AddressHistory => (canBack(history) ? { ...history, index: history.index - 1 } : history);
export const goForward = (history: AddressHistory): AddressHistory => (canForward(history) ? { ...history, index: history.index + 1 } : history);
