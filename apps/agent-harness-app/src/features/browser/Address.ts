import { LocalUrlReason, localUrl } from "@agent-harness/protocol/LocalUrl";

// The address of the Browser pane (pure). What a person types becomes a url only through the shared rule `localUrl` (the same one `candidate_view`
// uses): this file adds the typing shortcuts (a bare port, a host:port) and the pane's own back/forward stack, never a second host rule.

export const AddressReason = { ...LocalUrlReason, Empty: "empty" } as const;
export type AddressReason = (typeof AddressReason)[keyof typeof AddressReason];

export type AddressResult =
  | { readonly ok: true; readonly url: string }
  /** `external` is the http or https url the text names when it is only the allowlist that refuses it (it can be opened outside the app), else null. */
  | { readonly ok: false; readonly reason: AddressReason; readonly external: string | null };

const BARE_PORT = /^:?(\d{1,5})(\/.*)?$/;
const HAS_SCHEME = /^[a-z][a-z0-9+.-]*:\/\//i;

/** The candidate url of typed text: `3000` and `:3000` are `http://localhost:3000`, a text without a scheme gets `http://`. */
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

// ---- the pane's own history (limited: the page's own links are not seen, only the addresses typed or picked here)

export const HISTORY_MAX = 50;
export type AddressHistory = { readonly entries: readonly string[]; readonly index: number };

export const emptyHistory = (): AddressHistory => ({ entries: [], index: -1 });
export const historyOf = (url: string | undefined): AddressHistory => (url === undefined || url === "" ? emptyHistory() : { entries: [url], index: 0 });
export const currentOf = (history: AddressHistory): string | null => history.entries[history.index] ?? null;

/** A new address after the current one (the forward part is dropped); the same address twice in a row is one entry; the oldest go past `HISTORY_MAX`. */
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
