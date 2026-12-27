import { TriangleAlertIcon } from "lucide-react";
import { useEffect, useLayoutEffect, useMemo, useReducer, useState } from "react";
import { useBrowserOcclusion } from "./features/browser/useBrowserOcclusion";

import { Alert, AlertDescription, AlertTitle } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { CodeBlock, CodeBlockContent } from "@/components/ui/code-block";
import { Spinner } from "@/components/ui/spinner";
import { StartupTitleBar } from "./features/shell/WindowControls";
import { App } from "./App";
import { BootEventKind, BootPhase, bootStep, initialBoot } from "./BootState";
import { RESTARTING_TIMEOUT_MS } from "./connection/Swap";
import { connect } from "./connection/Connect";
import type { Connection } from "./connection/Connect";
import { planConnection, withoutCredentials } from "./connection/Plan";
import type { ConnectionPlan } from "./connection/Plan";
import type { SidecarStatus } from "./sidecar/Manager";
import { BUILD_BUNDLE_VERSION, checkBundle, markLoading, markReady } from "./sidecar/WebBundle";


export const planOfWindow = (): ConnectionPlan =>
  planConnection({ search: window.location.search, env: import.meta.env as Record<string, string | boolean | undefined>, tauri: "__TAURI_INTERNALS__" in window });

export function Boot({ plan: given, onConnected, connector = connect }: { plan?: ConnectionPlan; onConnected?: (connection: Connection) => void; connector?: typeof connect }) {
  const plan = useMemo(() => given ?? planOfWindow(), [given]);
  const [boot, send] = useReducer(bootStep, undefined, initialBoot);
  const [attempt, setAttempt] = useState(0);

  useEffect(() => {
    let alive = true;
    let opened: Connection | null = null;
    send({ kind: BootEventKind.Retry });
    const progress = (status: SidecarStatus): void => {
      if (alive) {
        send({ kind: BootEventKind.Progress, status });
      }
    };
    connector(plan, progress).then(
      (connection) => {
        opened = connection;
        if (!alive) {
          void connection.dispose();
          return;
        }
        if (plan.mode === "browser" && window.location.search.includes("token=")) {
          window.history.replaceState(null, "", `${window.location.pathname}${withoutCredentials(window.location.search)}${window.location.hash}`);
        }
        onConnected?.(connection);
        send({ kind: BootEventKind.Connected, connection });
      },
      (error: unknown) => {
        if (alive) {
          send({ kind: BootEventKind.ConnectFailed, message: error instanceof Error ? error.message : String(error), log: (error as { log?: readonly string[] }).log ?? [] });
        }
      },
    );
    return () => {
      alive = false;
      void opened?.dispose();
    };
  }, [plan, attempt, onConnected, connector]);

  const swap = boot.phase === BootPhase.Ready || boot.phase === BootPhase.Restarting ? boot.connection.swap : undefined;
  useEffect(() => {
    if (swap === undefined) {
      return undefined;
    }
    const stop = swap.onChange((event) => send({ kind: event === "pending" ? BootEventKind.Restarting : BootEventKind.Rebound }));
    if (swap.pending()) {
      send({ kind: BootEventKind.Restarting });
    }
    return stop;
  }, [swap]);
  const connection = boot.phase === BootPhase.Ready ? boot.connection : undefined;
  useEffect(() => {
    if (connection === undefined) {
      return;
    }
    markReady(window.sessionStorage, BUILD_BUNDLE_VERSION);
    const baseUrl = connection.mode === "tauri" ? connection.swap?.endpoint?.().baseUrl : undefined;
    if (baseUrl === undefined) {
      return;
    }
    void checkBundle({ sidecarUrl: baseUrl, running: BUILD_BUNDLE_VERSION, fetchFn: (url, init) => fetch(url, init), store: window.sessionStorage }).then((decision) => {
      if (decision.action === "load") {
        markLoading(window.sessionStorage, decision.version);
        window.location.replace(decision.url);
      }
    });
  }, [connection]);
  const restarting = boot.phase === BootPhase.Restarting;
  const nativeOverlay=useBrowserOcclusion(restarting);
  useLayoutEffect(()=>{if(!restarting)nativeOverlay.complete(false);},[restarting]);
  useEffect(() => {
    if (!restarting || swap === undefined) {
      return undefined;
    }
    let alive = true;
    swap.waitForEndpoint(RESTARTING_TIMEOUT_MS).catch((error: unknown) => {
      if (alive) {
        send({ kind: BootEventKind.ConnectFailed, message: error instanceof Error ? error.message : String(error), log: [] });
      }
    });
    return () => {
      alive = false;
    };
  }, [restarting, swap]);
  if (boot.phase === BootPhase.Ready || boot.phase === BootPhase.Restarting) {
    return (
      <>
        <App connection={boot.connection} />
        {restarting&&(!nativeOverlay.managed||nativeOverlay.open) ? (
          <>
            <StartupTitleBar shellMounted />
            <div data-native-restart-overlay className="fixed inset-x-0 bottom-0 top-0 z-50 flex flex-col items-center justify-center gap-3 bg-background/90 text-center" role="status">
              <Spinner className="size-6" />
              <h1 className="text-lg font-semibold">Agent Harness</h1>
              <p className="text-sm text-muted-foreground">{boot.message}...</p>
            </div>
          </>
        ) : null}
      </>
    );
  }
  if (boot.phase === BootPhase.Failed) {
    return (
      <>
        <StartupTitleBar />
        <div className="mx-auto flex min-h-screen w-full max-w-xl flex-col justify-center gap-4 p-6">
          <Alert variant="destructive">
            <TriangleAlertIcon />
            <AlertTitle>The engine did not start</AlertTitle>
            <AlertDescription>{boot.message}</AlertDescription>
          </Alert>
          {boot.log.length === 0 ? null : (
            <CodeBlock size="sm" aria-label="Engine log">
              <CodeBlockContent wrap>{boot.log.join("\n")}</CodeBlockContent>
            </CodeBlock>
          )}
          <Button type="button" className="self-start" onClick={() => setAttempt((count) => count + 1)}>
            Try again
          </Button>
        </div>
      </>
    );
  }
  return (
    <>
      <StartupTitleBar />
      <div className="flex min-h-screen flex-col items-center justify-center gap-3 text-center" role="status">
        <Spinner className="size-6" />
        <h1 className="text-lg font-semibold">Agent Harness</h1>
        <p className="text-sm text-muted-foreground">{boot.step}...</p>
      </div>
    </>
  );
}
