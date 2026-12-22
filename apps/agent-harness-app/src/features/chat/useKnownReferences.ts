import { useMemo } from "react";

import { CatalogueStatus } from "../editor/ReferenceTokens";
import type { ReferenceCatalogue } from "../editor/ReferenceTokens";
import { useSkillList, useUserPromptList } from "./Menus";

export function useKnownReferences(): ReferenceCatalogue {
  const skills = useSkillList(true);
  const prompts = useUserPromptList(null, true);
  return useMemo<ReferenceCatalogue>(() => {
    if (skills.data === undefined) return skills.isError ? { status: CatalogueStatus.Failed } : { status: CatalogueStatus.Loading };
    return {
      status: CatalogueStatus.Ready,
      skills: new Set(skills.data.map((skill) => skill.name)),
      prompts: new Set((prompts.data ?? []).map((prompt) => prompt.name)),
      paths: new Set(),
      folders: new Set(),
    };
  }, [skills.data, skills.isError, prompts.data]);
}
