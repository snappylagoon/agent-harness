import { createContext, lazy, Suspense, useCallback, useContext, useState, type ReactNode } from "react";

const Body = lazy(() => import("./AutomationDialog").then((module) => ({ default: module.AutomationDialog })));
const OpenAutomation = createContext<((sessionId: string) => void) | null>(null);
type Selection = { kind: "closed" } | { kind: "open"; sessionId: string };

/** Above responsive menus: resizing/reparenting a session row must not unmount its editor or draft. */
export function AutomationProvider({ children }: { children: ReactNode }) {
  const [selection, setSelection] = useState<Selection>({ kind: "closed" });
  const open = useCallback((sessionId: string) => setSelection({ kind: "open", sessionId }), []);
  const sessionId = selection.kind === "open" ? selection.sessionId : null;
  return <OpenAutomation.Provider value={open}>
    {children}
    {sessionId === null ? null : <Suspense fallback={<p role="status">Loading automation editor…</p>}>
      <Body key={sessionId} sessionId={sessionId} onClose={() => setSelection((current) => current.kind === "open" && current.sessionId === sessionId ? { kind: "closed" } : current)} />
    </Suspense>}
  </OpenAutomation.Provider>;
}

export function useOpenAutomation(): (sessionId: string) => void {
  const open = useContext(OpenAutomation);
  if (open === null) throw new Error("Automation menu requires AutomationProvider");
  return open;
}
