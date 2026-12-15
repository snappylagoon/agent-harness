/**
 * Refs: the table that names elements for the model. An id is `f<frameNumber>e<n>`, minted once per element and never recycled. The table holds only weak
 * references, so it never keeps a removed node alive; a `FinalizationRegistry` drops the entry when the node is collected.
 *
 * Lifecycle of one ref (`nextRefState`, pure):
 *   live  --navigated-->    stale(stale_element)       (terminal: a new document starts a new table)
 *   live  --disconnected--> stale(detached)            (the node left the document)
 *   live  --collected-->    stale(not_found)
 *   stale --rebound-->      live                        (the fingerprint found the same element again; not after navigation)
 *   stale --other events--> stale (the first reason is kept)
 *
 * Exports: `RefPhase`, `RefEvent`, `RefState`, `nextRefState`, `Fingerprint`, `fingerprintOf`, `ResolvedRef`, `RefTable`, `createRefTable`.
 */
import { BrowserDriverResultCode } from "@agent-harness/protocol/BrowserDriverScript";
import { children, isConnected, localName, ownerDocument, parentElement, rootCall } from "./Primordials";
import { accessibleName, roleOf } from "./Roles";

export const RefPhase = { Live: "live", Stale: "stale" } as const;
export const RefEvent = { Navigated: "navigated", Disconnected: "disconnected", Collected: "collected", Rebound: "rebound" } as const;
export type RefEvent = typeof RefEvent[keyof typeof RefEvent];
export type StaleCode = typeof BrowserDriverResultCode.StaleElement | typeof BrowserDriverResultCode.Detached | typeof BrowserDriverResultCode.NotFound;
export type RefState = { readonly phase: typeof RefPhase.Live } | { readonly phase: typeof RefPhase.Stale; readonly code: StaleCode };

const LIVE: RefState = { phase: RefPhase.Live };
const STALE_CODE: Readonly<Record<Exclude<RefEvent, typeof RefEvent.Rebound>, StaleCode>> = {
  [RefEvent.Navigated]: BrowserDriverResultCode.StaleElement,
  [RefEvent.Disconnected]: BrowserDriverResultCode.Detached,
  [RefEvent.Collected]: BrowserDriverResultCode.NotFound,
};

export function nextRefState(state: RefState, event: RefEvent): RefState {
  if (event === RefEvent.Rebound) return state.phase === RefPhase.Stale && state.code === BrowserDriverResultCode.StaleElement ? state : LIVE;
  return state.phase === RefPhase.Stale ? state : { phase: RefPhase.Stale, code: STALE_CODE[event] };
}

/** What identifies an element across a re-render: role, name, tag and position among same-tag siblings. */
export interface Fingerprint { readonly role: string | null; readonly name: string; readonly tag: string; readonly index: number }
const NAME_LIMIT = 200;

function sameTagSiblings(element: Element): Element[] {
  const parent = parentElement(element);
  if (parent === null) return [element];
  return Array.from(children(parent)).filter((sibling) => localName(sibling) === localName(element));
}

export function fingerprintOf(element: Element): Fingerprint {
  return { role: roleOf(element), name: accessibleName(element).slice(0, NAME_LIMIT), tag: localName(element), index: Math.max(0, sameTagSiblings(element).indexOf(element)) };
}

const matchesFingerprint = (element: Element, print: Fingerprint): boolean => localName(element) === print.tag && roleOf(element) === print.role && accessibleName(element).slice(0, NAME_LIMIT) === print.name;

export type ResolvedRef = { readonly kind: typeof RefPhase.Live; readonly element: Element } | { readonly kind: typeof RefPhase.Stale; readonly code: StaleCode };

interface Entry { target: WeakRef<Element>; state: RefState; print: Fingerprint; parent: WeakRef<Element> | null }

export interface RefTable {
  readonly frameNumber: number;
  /** The id of the element, minted on first use (the fingerprint is computed when not given). */
  refFor(element: Element, print?: Fingerprint): string;
  resolveRef(ref: string): ResolvedRef;
  /** Every ref goes stale (a navigation or a new document). */
  invalidateAll(): void;
  stateOf(ref: string): RefState | null;
  readonly size: number;
}

export function createRefTable(frameNumber: number): RefTable {
  const entries = new Map<string, Entry>();
  const ids = new WeakMap<Element, string>();
  let counter = 0;
  const registry = typeof FinalizationRegistry === "function" ? new FinalizationRegistry<string>((id) => entries.delete(id)) : null;

  const connected = (element: Element): boolean => isConnected(element) && ownerDocument(element) === globalThis.document;

  function rebind(id: string, entry: Entry, old: Element): Element | null {
    const document = ownerDocument(old) ?? globalThis.document;
    const candidates = Array.from(rootCall<ArrayLike<Element>>("querySelectorAll")(document, entry.print.tag) ?? []).filter((candidate) => matchesFingerprint(candidate, entry.print));
    const parent = entry.parent?.deref();
    const siblings = parent && connected(parent) ? Array.from(children(parent)).filter((sibling) => localName(sibling) === entry.print.tag) : [];
    const found = siblings[entry.print.index] && matchesFingerprint(siblings[entry.print.index] as Element, entry.print) ? (siblings[entry.print.index] as Element) : candidates.length === 1 ? (candidates[0] as Element) : null;
    if (found === null || ids.has(found)) return null;
    ids.set(found, id);
    entry.target = new WeakRef(found);
    entry.parent = parentElement(found) === null ? null : new WeakRef(parentElement(found) as Element);
    registry?.register(found, id);
    return found;
  }

  return {
    frameNumber,
    get size() { return entries.size; },
    refFor(element, print) {
      const known = ids.get(element);
      if (known !== undefined) return known;
      counter += 1;
      const id = `f${frameNumber}e${counter}`;
      const parent = parentElement(element);
      ids.set(element, id);
      entries.set(id, { target: new WeakRef(element), state: LIVE, print: print ?? fingerprintOf(element), parent: parent === null ? null : new WeakRef(parent) });
      registry?.register(element, id);
      return id;
    },
    resolveRef(ref) {
      const entry = entries.get(ref);
      if (entry === undefined) return { kind: RefPhase.Stale, code: BrowserDriverResultCode.NotFound };
      if (entry.state.phase === RefPhase.Stale && entry.state.code === BrowserDriverResultCode.StaleElement) return { kind: RefPhase.Stale, code: entry.state.code };
      const element = entry.target.deref();
      if (element === undefined) {
        entry.state = nextRefState(entry.state, RefEvent.Collected);
        return { kind: RefPhase.Stale, code: (entry.state as { code: StaleCode }).code };
      }
      if (connected(element)) {
        entry.state = nextRefState(entry.state, RefEvent.Rebound);
        return { kind: RefPhase.Live, element };
      }
      entry.state = nextRefState(entry.state, RefEvent.Disconnected);
      const found = rebind(ref, entry, element);
      if (found === null) return { kind: RefPhase.Stale, code: (entry.state as { code: StaleCode }).code };
      entry.state = nextRefState(entry.state, RefEvent.Rebound);
      return { kind: RefPhase.Live, element: found };
    },
    invalidateAll() {
      for (const entry of entries.values()) entry.state = nextRefState(entry.state, RefEvent.Navigated);
    },
    stateOf: (ref) => entries.get(ref)?.state ?? null,
  };
}
