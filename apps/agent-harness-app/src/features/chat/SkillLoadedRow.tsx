import { TriangleAlertIcon } from "lucide-react";

import { SkillIcon } from "../kinds/KindIcons";
import type { SkillLoad, SkillToolsCheck } from "../../feed/Reducer";
import { loadedText, toolsLoadedText, toolUnavailableText, unresolvedText } from "./SkillLoadedText";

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
              <p data-slot="skill-loaded" className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <SkillIcon aria-hidden className="size-3.5 shrink-0" />
                <span>{loaded}</span>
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

// The rows a `skill.tools_checked` event adds: one muted line for the tools loaded, one warning line per tool that was not.
export function SkillToolsRows({ checks }: { readonly checks: readonly SkillToolsCheck[] }) {
  return (
    <>
      {checks.map((check, index) => {
        const loaded = toolsLoadedText(check);
        return (
          <div key={`skilltools${index}`} className="flex flex-col gap-1">
            {loaded === null ? null : (
              <p data-slot="skill-tools-loaded" className="flex items-center gap-1.5 text-xs text-muted-foreground">
                <SkillIcon aria-hidden className="size-3.5 shrink-0" />
                <span>{loaded}</span>
              </p>
            )}
            {check.unavailable.map((tool) => (
              <p key={tool.name} role="status" data-slot="skill-tool-unavailable" className="flex items-center gap-1.5 text-xs text-destructive">
                <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
                <span>{toolUnavailableText(check.skill, tool)}</span>
              </p>
            ))}
          </div>
        );
      })}
    </>
  );
}
