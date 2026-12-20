/// <reference path="./Markdown.d.ts" />
import { definePlugin, PluginCapability } from "@agent-harness/kernel";

import { readSkillText, registerSkill } from "./Directory";

// The skills of `config/skills/agha-*`, as text, so a compiled program carries them (docs/MARKETPLACE.md, "Internal skills").
import aghaAddMcp from "../../../config/skills/agha-add-mcp/SKILL.md" with { type: "text" };
import aghaAddTool from "../../../config/skills/agha-add-tool/SKILL.md" with { type: "text" };
import aghaAddSkill from "../../../config/skills/agha-add-skill/SKILL.md" with { type: "text" };
import aghaEditModels from "../../../config/skills/agha-edit-models/SKILL.md" with { type: "text" };
import aghaEditPrompts from "../../../config/skills/agha-edit-prompts/SKILL.md" with { type: "text" };
import aghaEditCore from "../../../config/skills/agha-edit-core/SKILL.md" with { type: "text" };
import aghaEditUi from "../../../config/skills/agha-edit-ui/SKILL.md" with { type: "text" };
import aghaShellFiles from "../../../config/skills/agha-shell-files/SKILL.md" with { type: "text" };
import aghaUiPlugin from "../../../config/skills/agha-ui-plugin/SKILL.md" with { type: "text" };
import aghaWorktrees from "../../../config/skills/agha-worktrees/SKILL.md" with { type: "text" };
import computerUse from "../../../config/skills/computer-use/SKILL.md" with { type: "text" };
import browserRequests from "../../../config/skills/browser-requests/SKILL.md" with { type: "text" };

// The files a skill attaches (a JSON file imported as text is typed as JSON by tsc: cast where used) (`references/`, `templates/`), as text too: `skills` (op `file`) read them from `AiSkill.files`.
// `tests/agent/SkillFiles.test.ts` fails when a file of `config/skills/<name>` is missing here.
import uiRefComposer from "../../../config/skills/agha-ui-plugin/references/composer.md" with { type: "text" };
import uiRefModule from "../../../config/skills/agha-ui-plugin/references/module.md" with { type: "text" };
import uiRefNavItem from "../../../config/skills/agha-ui-plugin/references/nav-item.md" with { type: "text" };
import uiRefPane from "../../../config/skills/agha-ui-plugin/references/pane.md" with { type: "text" };
import uiRefPanel from "../../../config/skills/agha-ui-plugin/references/panel.md" with { type: "text" };
import uiRefSettingsTab from "../../../config/skills/agha-ui-plugin/references/settings-tab.md" with { type: "text" };
import uiRefVerification from "../../../config/skills/agha-ui-plugin/references/verification.md" with { type: "text" };
import uiTplManifest from "../../../config/skills/agha-ui-plugin/templates/ui.plugin.json" with { type: "text" };
import uiTplComposerPackage from "../../../config/skills/agha-ui-plugin/templates/composer/package.json" with { type: "text" };
// @ts-expect-error a TSX file imported as text: tsc wants --jsx, Bun embeds the text
import uiTplComposerIndex from "../../../config/skills/agha-ui-plugin/templates/composer/src/index.tsx" with { type: "text" };
import uiTplComposerManifest from "../../../config/skills/agha-ui-plugin/templates/composer/ui.plugin.json" with { type: "text" };
import uiTplModulePackage from "../../../config/skills/agha-ui-plugin/templates/module/package.json" with { type: "text" };
// @ts-expect-error a TSX file imported as text: tsc wants --jsx, Bun embeds the text
import uiTplModuleIndex from "../../../config/skills/agha-ui-plugin/templates/module/src/index.tsx" with { type: "text" };
import uiTplModuleManifest from "../../../config/skills/agha-ui-plugin/templates/module/ui.plugin.json" with { type: "text" };
import shellRefLinux from "../../../config/skills/agha-shell-files/references/linux.md" with { type: "text" };
import shellRefMacos from "../../../config/skills/agha-shell-files/references/macos.md" with { type: "text" };
import shellRefMobile from "../../../config/skills/agha-shell-files/references/mobile.md" with { type: "text" };
import shellRefWindows from "../../../config/skills/agha-shell-files/references/windows-powershell.md" with { type: "text" };

/** The folder name of each skill to its SKILL.md: the name the front matter must carry. */
export const INTERNAL_SKILLS: Readonly<Record<string, string>> = {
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
  "browser-requests": browserRequests,
  "computer-use": computerUse,
};

/** The folder name of each skill to the text of its attached files, by path with `/` from the skill folder (SKILL.md left out). */
export const INTERNAL_SKILL_FILES: Readonly<Record<string, Readonly<Record<string, string>>>> = {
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

/**
 * Plugin `skills-internal`: registers the skills that explain how to configure the harness itself (add a skill, add an MCP server, edit the UI), the same
 * files as `config/skills/agha-*`, embedded in the program so the compiled sidecar has them with no folder to ship. They are on-demand skills: the
 * model sees a name and a description, and the `skills` tool gives the body. Leave the row out to have none of them.
 */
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
