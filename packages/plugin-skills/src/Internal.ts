/// <reference path="./Markdown.d.ts" />
import { definePlugin, PluginCapability } from "@agent-harness/kernel";

import { readSkillText, registerSkill } from "./Directory";

import { aghaAddMcp, aghaAddTool, aghaAddSkill, aghaEditModels, aghaEditPrompts, aghaEditCore, aghaEditUi, agha, aghaOrchestrator, aghaShellFiles, aghaUiPlugin, aghaWorktrees, aghaSettings, computerUse, browserRequests, uiRefComposer, uiRefModule, uiRefNavItem, uiRefPane, uiRefPanel, uiRefSettingsTab, uiRefVerification, uiTplManifest, uiTplComposerPackage, uiTplComposerIndex, uiTplComposerManifest, uiTplModulePackage, uiTplModuleIndex, uiTplModuleManifest, shellRefLinux, shellRefMacos, shellRefMobile, shellRefWindows, researchIndex, researchGlossary, researchWorkflow, reviewIndex, reviewGlossary, reviewWorkflow, gatedReview } from "../../../config/skills/Texts";

export const INTERNAL_SKILLS: Readonly<Record<string, string>> = {
  agha,
  "agha-research": researchIndex,
  "agha-code-review": reviewIndex,
  "agha-orchestrator": aghaOrchestrator,
  "agha-add-mcp": aghaAddMcp,
  "agha-add-skill": aghaAddSkill,
  "agha-add-tool": aghaAddTool,
  "agha-edit-core": aghaEditCore,
  "agha-edit-models": aghaEditModels,
  "agha-edit-prompts": aghaEditPrompts,
  "agha-edit-ui": aghaEditUi,
  "agha-shell-files": aghaShellFiles,
  "agha-ui-plugin": aghaUiPlugin,
  "agha-worktrees": aghaWorktrees,
  "agha-settings": aghaSettings,
  "browser-requests": browserRequests,
  "computer-use": computerUse,
};

export const INTERNAL_SKILL_FILES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
  "agha-research": { "references/glossary.md": researchGlossary, "references/workflow.md": researchWorkflow },
  "agha-code-review": { "references/glossary.md": reviewGlossary, "references/workflow.md": reviewWorkflow, "references/gated-review.md": gatedReview },
  "agha-shell-files": {
    "references/linux.md": shellRefLinux,
    "references/macos.md": shellRefMacos,
    "references/mobile.md": shellRefMobile,
    "references/windows-powershell.md": shellRefWindows,
  },
  "agha-ui-plugin": {
    "references/composer.md": uiRefComposer,
    "references/module.md": uiRefModule,
    "references/nav-item.md": uiRefNavItem,
    "references/pane.md": uiRefPane,
    "references/panel.md": uiRefPanel,
    "references/settings-tab.md": uiRefSettingsTab,
    "references/verification.md": uiRefVerification,
    "templates/ui.plugin.json": uiTplManifest as unknown as string,
    "templates/composer/package.json": uiTplComposerPackage as unknown as string,
    "templates/composer/src/index.tsx": uiTplComposerIndex as unknown as string,
    "templates/composer/ui.plugin.json": uiTplComposerManifest as unknown as string,
    "templates/module/package.json": uiTplModulePackage as unknown as string,
    "templates/module/src/index.tsx": uiTplModuleIndex as unknown as string,
    "templates/module/ui.plugin.json": uiTplModuleManifest as unknown as string,
  },
};

export default definePlugin<Record<string, never>>({
  name: "skills-internal",
  inject: ["skills", "commands"],
  capabilities: [PluginCapability.ContributeSkills, PluginCapability.ContributeCommands],
  apply(ctx) {
    for (const [name, markdown] of Object.entries(INTERNAL_SKILLS)) {
      const { skill } = readSkillText(markdown, `config/skills/${name}/SKILL.md`, `internal/${name}`, INTERNAL_SKILL_FILES[name] ?? {});
      registerSkill(ctx, skill, name);
    }
  },
});
