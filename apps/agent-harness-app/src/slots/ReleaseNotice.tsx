import { Button } from "@/components/ui/button";
import {useRef} from "react";
import {useBrowserOverlayBox} from "../features/browser/useBrowserOverlayBox";

// Shown when the host answers from another release than the one the app first heard (it was upgraded under the open window): the app applies nothing
// from it, because the entries may need a contract or a runtime this window does not have, and offers a reload.

export function ReleaseNotice() {
  const box=useRef<HTMLDivElement>(null);const allocation=useBrowserOverlayBox(box,"release");
  return (
    <div ref={box} style={allocation} role="status" data-ui-release className="fixed inset-x-0 top-0 z-50 flex items-center justify-center gap-3 bg-muted px-3 py-1 text-sm">
      <span>The host was updated. Plugin changes are paused until the app reloads.</span>
      <Button type="button" size="xs" onClick={() => window.location.reload()}>
        Reload the app
      </Button>
    </div>
  );
}
