import type * as Authored from "@agent-harness/plugin-skills/Authored";
import type * as Directory from "@agent-harness/plugin-skills/Directory";
import type * as Skills from "@agent-harness/plugin-skills";

/** Narrow host-owned capability over the skills plugin's folder discovery, reading, writing and references. */
export type HostSkills = {
  readonly projectSubdir: typeof Authored.PROJECT_SKILLS_SUBDIR;
  readonly externalRoots: typeof Directory.externalSkillRoots;
  readonly folders: typeof Directory.skillFolders;
  readonly readFolder: typeof Directory.readSkillFolder;
  readonly readFiles: typeof Directory.readSkillFiles;
  readonly snapshot: typeof Directory.skillFolderSnapshot;
  readonly countBroken: typeof Skills.countBroken;
  readonly resolveReferences: typeof Skills.resolveSkillReferences;
  readonly nameRule: typeof Authored.SKILL_NAME_RULE;
  readonly renameFolder: typeof Authored.renameSkillFolder;
  readonly writeFolder: typeof Authored.writeSkillFolder;
};
