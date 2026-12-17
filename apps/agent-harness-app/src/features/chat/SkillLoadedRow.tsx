import { TriangleAlertIcon } from "lucide-react";

import type { SkillLoad } from "../../feed/Reducer";
import { loadedText, unresolvedText } from "./SkillLoadedText";

// The rows a `skill.loaded` event adds above a turn: one muted line for what loaded, one warning line per name that did not resolve.
// Names are drawn as text. Nothing here is sent to a model.

export function SkillLoadedRows({ loads }: { readonly loads: readonly SkillLoad[] }) {
  return (
    <>
      {loads.map((load, index) => {
        const loaded = loadedText(load);
        return (
          <div key={`skill${index}`} className="flex flex-col gap-1">
            {loaded === null ? null : (
              <p data-slot="skill-loaded" className="text-xs text-muted-foreground">
                {loaded}
              </p>
            )}
            {load.unresolved.map((name) => (
              <p key={name} role="status" data-slot="skill-unresolved" className="flex items-center gap-1.5 text-xs text-destructive">
                <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
                <span>{unresolvedText(name)}</span>
              </p>
            ))}
          </div>
        );
      })}
    </>
  );
}
