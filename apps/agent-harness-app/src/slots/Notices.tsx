import { Button } from "@/components/ui/button";
import { Link } from "../router/Router";
import { EXTENSIONS_ROUTE } from "./Placeholder";
import { dismissTurnedOff, setSafe, useSession } from "./Session";
import {useRef} from "react";
import {useBrowserOverlayBox} from "../features/browser/useBrowserOverlayBox";

// The two bars the plugin UI can show over the app: safe mode (with the way out) and the plugins this window turned off after repeated crashes.

export function SessionNotices() {
  const { safe, turnedOff } = useSession();
  const safeBox=useRef<HTMLDivElement>(null),offBox=useRef<HTMLDivElement>(null);
  const safeAllocation=useBrowserOverlayBox(safeBox,safe),offAllocation=useBrowserOverlayBox(offBox,turnedOff.join("\n"));
  return (
    <>
      {safe ? (
        <div ref={safeBox} style={safeAllocation} role="status" data-ui-safe className="fixed inset-x-0 bottom-0 z-50 flex items-center justify-center gap-3 bg-muted px-3 py-1 text-sm">
          <span>Safe mode: no plugin is loaded.</span>
          <Button type="button" size="xs" variant="outline" onClick={() => setSafe(false)}>
            Leave safe mode
          </Button>
        </div>
      ) : null}
      {turnedOff.length === 0 ? null : (
        <div ref={offBox} style={offAllocation} role="alert" data-ui-turned-off className="fixed inset-x-0 top-0 z-50 flex items-center justify-center gap-3 bg-destructive/10 px-3 py-1 text-sm">
          <span>{turnedOff.map((name) => `plugin ${name} was turned off`).join("; ")}</span>
          <Link to={EXTENSIONS_ROUTE} className="underline underline-offset-2">
            Extensions
          </Link>
          <Button type="button" size="xs" variant="ghost" onClick={dismissTurnedOff}>
            Dismiss
          </Button>
        </div>
      )}
    </>
  );
}
