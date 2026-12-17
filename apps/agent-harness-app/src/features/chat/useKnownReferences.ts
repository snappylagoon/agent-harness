import { useMemo } from "react";

import { CatalogueStatus } from "../editor/ReferenceTokens";
import type { ReferenceCatalogue } from "../editor/ReferenceTokens";
import { useSkillList } from "./Menus";

/**
 * What the transcript validates sent tokens against. Skills come from `skills.list`; a loading or failed list is not ready, so the text stays plain and nothing blocks.
 * Paths have no catalogue source in the transcript yet (a host check that a file exists is a follow-up), so `@file` stays text.
 */
export function useKnownReferences(): ReferenceCatalogue {
  const skills = useSkillList(true);
  return useMemo<ReferenceCatalogue>(() => {
    if (skills.data === undefined) return skills.isError ? { status: CatalogueStatus.Failed } : { status: CatalogueStatus.Loading };
    return { status: CatalogueStatus.Ready, skills: new Set(skills.data.map((skill) => skill.name)), paths: new Set(), folders: new Set() };
  }, [skills.data, skills.isError]);
}
