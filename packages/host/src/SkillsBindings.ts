import { PROJECT_SKILLS_SUBDIR, SKILL_NAME_RULE, renameSkillFolder, writeSkillFolder } from "@agent-harness/plugin-skills/Authored";
import { externalSkillRoots, readSkillFiles, readSkillFolder, skillFolderSnapshot, skillFolders } from "@agent-harness/plugin-skills/Directory";
import { countBroken, resolveSkillReferences } from "@agent-harness/plugin-skills";

import type { HostSkills } from "./HostSkills";

/** The host composition root wiring the concrete skills plugin operations into HostSkills. */
export const hostSkills = {
  projectSubdir: PROJECT_SKILLS_SUBDIR,
  externalRoots: externalSkillRoots,
  folders: skillFolders,
  readFolder: readSkillFolder,
  readFiles: readSkillFiles,
  snapshot: skillFolderSnapshot,
  countBroken,
  resolveReferences: resolveSkillReferences,
  nameRule: SKILL_NAME_RULE,
  renameFolder: renameSkillFolder,
  writeFolder: writeSkillFolder,
} satisfies HostSkills;
