import { ArrowLeftIcon, ArrowRightIcon, ExternalLinkIcon, RefreshCwIcon } from "lucide-react";
import { useCallback, useEffect, useRef, useState } from "react";
import type { FormEvent } from "react";

import { Button } from "@/components/ui/button";

import { useConnection } from "../../client/ClientProvider";
import { native } from "../../native/Native";
import { AddressReason, canBack, canForward, currentOf, goBack, goForward, historyOf, normalizeAddress, pushAddress, reasonText } from "./Address";
import type { AddressHistory } from "./Address";
import { forbidsFraming } from "./Framing";
import { COMMON_DEV_PORTS, detectLocalPorts, fetchProbe } from "./Ports";
import type { PortProbe } from "./Ports";

// The Browser pane of the dock (behind `dockEnabled`): an iframe on a page of this machine (docs/APP.md, "Layout model"). The address goes through the
// shared rule `localUrl` (only http://127.0.0.1 and http://localhost; the CSP `frame-src` says the same); any other address can only be opened outside the app
// (`native.openExternal`). The history is the pane's own and limited: the page's own links are not seen, only addresses typed or picked here.

/** What a test (or a build) may tune; a prop of the same name wins. */
export const browserSettings: { blockedAfterMs: number; probe: PortProbe } = { blockedAfterMs: 4000, probe: fetchProbe() };

/** Replace the settings; returns the function that restores them. */
export function setBrowserSettings(next: Partial<typeof browserSettings>): () => void {
  const before = { ...browserSettings };
  Object.assign(browserSettings, next);
  return () => Object.assign(browserSettings, before);
}

export const BLOCKED_TEXT = "This page does not allow embedding, or did not load";

export type BrowserPaneProps = {
  /** The url saved in the layout doc. */
  readonly url?: string;
  /** Called with every url the pane moves to (saved into the layout doc). */
  readonly onNavigate: (url: string) => void;
  /** The preview url of a candidate build, when the app knows one (no source in the UI today: nothing passes it). */
  readonly candidateUrl?: string;
  readonly extraHosts?: readonly string[];
  readonly blockedAfterMs?: number;
  readonly probe?: PortProbe;
};

const portOf = (url: string | undefined): number | null => {
  try {
    const port = Number(new URL(url ?? "").port);
    return Number.isInteger(port) && port > 0 ? port : null;
  } catch {
    return null;
  }
};

const openOutside = (url: string): void => {
  void native.openExternal(url).catch(() => undefined);
};

export function BrowserPane({ url, onNavigate, candidateUrl, extraHosts = [], blockedAfterMs, probe }: BrowserPaneProps) {
  const connection = useConnection();
  const sidecarPort = portOf(connection.swap?.endpoint?.().baseUrl);
  const [history, setHistory] = useState<AddressHistory>(() => historyOf(url));
  const [text, setText] = useState(url ?? "");
  const [rejected, setRejected] = useState<{ reason: AddressReason; external: string | null } | null>(null);
  const [bump, setBump] = useState(0);
  const [blocked, setBlocked] = useState(false);
  const [ports, setPorts] = useState<readonly number[]>([]);
  const current = currentOf(history);
  const waitMs = blockedAfterMs ?? browserSettings.blockedAfterMs;
  const probeOf = probe ?? browserSettings.probe;

  // A page that refuses framing still fires `load` (the browser shows its error page in the frame), so `load` alone proves nothing: the shell reads the
  // framing headers of the page (`forbidsFraming`) and a refusal shows the notice at once and stays. Where the headers cannot be read, or none refuses,
  // the older rule holds: no `load` within the wait means blocked or not loaded.
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const refused = useRef(false);
  useEffect(() => {
    setBlocked(false);
    refused.current = false;
    if (current === null) {
      return undefined;
    }
    let live = true;
    timer.current = setTimeout(() => setBlocked(true), waitMs);
    void native.frameHeaders(current).then((headers) => {
      if (live && headers !== null && forbidsFraming(headers, window.location.origin)) {
        refused.current = true;
        setBlocked(true);
      }
    });
    return () => {
      live = false;
      if (timer.current !== null) {
        clearTimeout(timer.current);
      }
    };
  }, [current, bump, waitMs]);
  const loaded = useCallback(() => {
    if (timer.current !== null) {
      clearTimeout(timer.current);
    }
    if (!refused.current) {
      setBlocked(false);
    }
  }, []);

  const scan = useCallback(() => {
    void detectLocalPorts(probeOf, COMMON_DEV_PORTS, sidecarPort === null ? [] : [sidecarPort]).then(setPorts);
  }, [probeOf, sidecarPort]);
  useEffect(scan, [scan]);

  const show = (next: AddressHistory): void => {
    setHistory(next);
    const at = currentOf(next);
    setText(at ?? "");
    setRejected(null);
    if (at !== null) {
      onNavigate(at);
    }
  };
  // every url that reaches the frame passed `normalizeAddress` (so the shared allowlist) first
  const go = (typed: string): void => {
    const result = normalizeAddress(typed, extraHosts);
    if (!result.ok) {
      setRejected({ reason: result.reason, external: result.external });
      return;
    }
    show(pushAddress(history, result.url));
  };
  const submit = (event: FormEvent): void => {
    event.preventDefault();
    go(text);
  };
  // the typed address when it is allowed, else the http(s) address it names, else the page shown
  const openTyped = (): void => {
    const result = normalizeAddress(text, extraHosts);
    const target = (result.ok ? result.url : result.external) ?? current;
    if (target !== null) {
      openOutside(target);
    }
  };
  const quickLinks = [...(candidateUrl === undefined ? [] : [candidateUrl]), ...ports.map((port) => `http://localhost:${port}`)];

  return (
    <section data-browser-pane="true" aria-label="Browser" className="flex h-full min-h-0 min-w-0 flex-col">
      <form onSubmit={submit} className="flex h-(--chrome-height) shrink-0 items-center gap-1 overflow-x-auto [scrollbar-width:none] border-b px-1 [&_button]:size-(--chrome-control-height) [&_button]:shrink-0">
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Back (this pane only)" title="Back (this pane only: limited to addresses typed or picked here)" disabled={!canBack(history)} onClick={() => show(goBack(history))}>
          <ArrowLeftIcon />
        </Button>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Forward (this pane only)" title="Forward (this pane only: limited to addresses typed or picked here)" disabled={!canForward(history)} onClick={() => show(goForward(history))}>
          <ArrowRightIcon />
        </Button>
        <Button type="button" variant="ghost" size="icon-sm" aria-label="Reload" title="Reload" disabled={current === null} onClick={() => setBump((value) => value + 1)}>
          <RefreshCwIcon />
        </Button>
        <input
          aria-label="Address"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "Enter" && (event.ctrlKey || event.metaKey)) {
              event.preventDefault();
              openTyped();
            }
          }}
          placeholder="3000, localhost:5173 or http://127.0.0.1:8080"
          spellCheck={false}
          className="h-(--chrome-control-height) min-w-24 flex-1 rounded-md border bg-background px-2 text-sm"
        />
        <Button type="button" variant="ghost" size="sm" aria-label="Open externally" title="Open in your own browser" disabled={current === null && text.trim() === ""} onClick={openTyped}>
          <ExternalLinkIcon />
        </Button>
      </form>
      {rejected === null ? null : (
        <p role="alert" className="flex items-center gap-2 border-b px-2 py-1 text-xs text-destructive">
          <span>{reasonText(rejected.reason)}</span>
          {rejected.external === null ? null : (
            <Button type="button" variant="link" size="xs" onClick={() => openOutside(rejected.external as string)}>
              Open externally
            </Button>
          )}
        </p>
      )}
      {blocked && current !== null ? (
        <div role="status" data-browser-blocked="true" className="flex items-center gap-2 border-b px-2 py-1 text-xs text-muted-foreground">
          <span>{BLOCKED_TEXT}</span>
          <Button type="button" variant="link" size="xs" onClick={() => openOutside(current)}>
            Open externally
          </Button>
        </div>
      ) : null}
      {current === null ? (
        <div data-browser-empty="true" className="flex flex-1 flex-col items-center justify-center gap-3 p-4 text-sm text-muted-foreground">
          <p>Open a page on this machine</p>
          <div className="flex flex-wrap items-center justify-center gap-2" aria-label="Quick links">
            {quickLinks.map((link) => (
              <Button key={link} type="button" variant="outline" size="xs" onClick={() => go(link)}>
                {link}
              </Button>
            ))}
            <Button type="button" variant="ghost" size="xs" onClick={scan}>
              Rescan
            </Button>
          </div>
        </div>
      ) : (
        <iframe
          key={bump}
          title="Browser page"
          src={current}
          sandbox="allow-scripts allow-forms allow-same-origin allow-popups"
          referrerPolicy="no-referrer"
          onLoad={loaded}
          className="min-h-0 w-full flex-1 border-0 bg-white"
        />
      )}
    </section>
  );
}
