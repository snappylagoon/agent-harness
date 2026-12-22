import { TriangleAlertIcon } from "lucide-react";

import { SkillIcon } from "../kinds/KindIcons";
import type { Part, SkillToolsCheck } from "../../feed/Reducer";
import { isFamilyOff, loadedText, toolsLoadedText, toolsOffText, toolsUnavailableText, unavailableGroups, unresolvedText } from "./SkillLoadedText";

const NOTE = "flex items-center gap-1.5 text-xs text-muted-foreground";
const WARNING = "flex items-center gap-1.5 text-xs text-destructive";

function ChecksRows({ check }: { readonly check: SkillToolsCheck }) {
  const loaded = toolsLoadedText(check);
  return (
    <>
      {loaded === null ? null : (
        <p data-slot="skill-tools-loaded" className={NOTE}>
          <SkillIcon aria-hidden className="size-3.5 shrink-0" />
          <span>{loaded}</span>
        </p>
      )}
      {isFamilyOff(check) ? (
        <p data-slot="skill-tools-off" className={NOTE}>
          <SkillIcon aria-hidden className="size-3.5 shrink-0" />
          <span>{toolsOffText(check)}</span>
        </p>
      ) : (
        unavailableGroups(check.unavailable).map((group) => (
          <p key={group.why} role="status" data-slot="skill-tool-unavailable" className={WARNING}>
            <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
            <span>{toolsUnavailableText(check.skill, group)}</span>
          </p>
        ))
      )}
    </>
  );
}

/** A skill load and the check of its tools, drawn where they happened in the turn. */
export function SkillRows({ part }: { readonly part: Extract<Part, { readonly kind: "skill" }> }) {
  const loaded = part.load === null ? null : loadedText(part.load);
  return (
    <div data-event="skill" data-status={part.status} className="flex flex-col gap-1">
      {loaded === null ? null : (
        <p data-slot="skill-loaded" className={NOTE}>
          <SkillIcon aria-hidden className="size-3.5 shrink-0" />
          <span>{loaded}</span>
        </p>
      )}
      {(part.load?.unresolved ?? []).map((name) => (
        <p key={name} role="status" data-slot="skill-unresolved" className={WARNING}>
          <TriangleAlertIcon aria-hidden className="size-3.5 shrink-0" />
          <span>{unresolvedText(name)}</span>
        </p>
      ))}
      {part.checks.map((check, index) => (
        <ChecksRows key={`${check.skill}${index}`} check={check} />
      ))}
    </div>
  );
}
