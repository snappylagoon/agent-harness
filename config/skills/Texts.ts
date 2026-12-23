/// <reference path="../../packages/plugin-skills/src/Markdown.d.ts" />
// The text of the internal skills. Plugin code imports this one file instead of reaching into each skill folder.
import aghaAddMcp from "./agha-add-mcp/SKILL.md" with { type: "text" };
import aghaAddTool from "./agha-add-tool/SKILL.md" with { type: "text" };
import aghaAddSkill from "./agha-add-skill/SKILL.md" with { type: "text" };
import aghaEditModels from "./agha-edit-models/SKILL.md" with { type: "text" };
import aghaEditPrompts from "./agha-edit-prompts/SKILL.md" with { type: "text" };
import aghaEditCore from "./agha-edit-core/SKILL.md" with { type: "text" };
import aghaEditUi from "./agha-edit-ui/SKILL.md" with { type: "text" };
import agha from "./agha/SKILL.md" with { type: "text" };
import aghaOrchestrator from "./agha-orchestrator/SKILL.md" with { type: "text" };
import aghaShellFiles from "./agha-shell-files/SKILL.md" with { type: "text" };
import aghaUiPlugin from "./agha-ui-plugin/SKILL.md" with { type: "text" };
import aghaWorktrees from "./agha-worktrees/SKILL.md" with { type: "text" };
import aghaSettings from "./agha-settings/SKILL.md" with { type: "text" };
import computerUse from "./computer-use/SKILL.md" with { type: "text" };
import browserRequests from "./browser-requests/SKILL.md" with { type: "text" };

import uiRefComposer from "./agha-ui-plugin/references/composer.md" with { type: "text" };
import uiRefModule from "./agha-ui-plugin/references/module.md" with { type: "text" };
import uiRefNavItem from "./agha-ui-plugin/references/nav-item.md" with { type: "text" };
import uiRefPane from "./agha-ui-plugin/references/pane.md" with { type: "text" };
import uiRefPanel from "./agha-ui-plugin/references/panel.md" with { type: "text" };
import uiRefSettingsTab from "./agha-ui-plugin/references/settings-tab.md" with { type: "text" };
import uiRefVerification from "./agha-ui-plugin/references/verification.md" with { type: "text" };
import uiTplManifest from "./agha-ui-plugin/templates/ui.plugin.json" with { type: "text" };
import uiTplComposerPackage from "./agha-ui-plugin/templates/composer/package.json" with { type: "text" };
// @ts-expect-error a TSX file imported as text: tsc wants --jsx, Bun embeds the text
import uiTplComposerIndex from "./agha-ui-plugin/templates/composer/src/index.tsx" with { type: "text" };
import uiTplComposerManifest from "./agha-ui-plugin/templates/composer/ui.plugin.json" with { type: "text" };
import uiTplModulePackage from "./agha-ui-plugin/templates/module/package.json" with { type: "text" };
// @ts-expect-error a TSX file imported as text: tsc wants --jsx, Bun embeds the text
import uiTplModuleIndex from "./agha-ui-plugin/templates/module/src/index.tsx" with { type: "text" };
import uiTplModuleManifest from "./agha-ui-plugin/templates/module/ui.plugin.json" with { type: "text" };
import shellRefLinux from "./agha-shell-files/references/linux.md" with { type: "text" };
import shellRefMacos from "./agha-shell-files/references/macos.md" with { type: "text" };
import shellRefMobile from "./agha-shell-files/references/mobile.md" with { type: "text" };
import shellRefWindows from "./agha-shell-files/references/windows-powershell.md" with { type: "text" };

import researchIndex from "./agha-research/SKILL.md" with { type: "text" };
import researchGlossary from "./agha-research/references/glossary.md" with { type: "text" };
import researchWorkflow from "./agha-research/references/workflow.md" with { type: "text" };
import reviewIndex from "./agha-code-review/SKILL.md" with { type: "text" };
import reviewGlossary from "./agha-code-review/references/glossary.md" with { type: "text" };
import reviewWorkflow from "./agha-code-review/references/workflow.md" with { type: "text" };
import gatedReview from "./agha-code-review/references/gated-review.md" with { type: "text" };

export { aghaAddMcp, aghaAddTool, aghaAddSkill, aghaEditModels, aghaEditPrompts, aghaEditCore, aghaEditUi, agha, aghaOrchestrator, aghaShellFiles, aghaUiPlugin, aghaWorktrees, aghaSettings, computerUse, browserRequests, uiRefComposer, uiRefModule, uiRefNavItem, uiRefPane, uiRefPanel, uiRefSettingsTab, uiRefVerification, uiTplManifest, uiTplComposerPackage, uiTplComposerIndex, uiTplComposerManifest, uiTplModulePackage, uiTplModuleIndex, uiTplModuleManifest, shellRefLinux, shellRefMacos, shellRefMobile, shellRefWindows, researchIndex, researchGlossary, researchWorkflow, reviewIndex, reviewGlossary, reviewWorkflow, gatedReview };
