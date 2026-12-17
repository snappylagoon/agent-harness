/** Where a skill or a script tool lives: the person's own folder (`user`) or the project's (`project`). The words are the wire values of the tool inputs. */
export type SkillWriterScope = "user" | "project";

/**
 * The service the plugin `skills-authored` mounts under the name `skill-writer`. The plugin `script-tools` reads it (optional) to write a skill together with
 * its tools, so neither plugin imports the other. Missing service: the tools are written without a skill.
 */
export interface ISkillWriterService {
  /** Write a new skill (same validation and rollback as `skill_write`); throws the reason and writes nothing on failure. `tools` names script tools the skill lists in its front matter. */
  create(input: {
    readonly scope: SkillWriterScope;
    readonly projectRoot: string | null;
    readonly name: string;
    readonly description: string;
    readonly whenToUse?: string;
    readonly body: string;
    readonly tools?: readonly string[];
    readonly files?: Readonly<Record<string, string>>;
    readonly author: string | null;
  }): Promise<{ readonly folder: string }>;
  /** Remove a skill folder and its registration (rolls back a skill just created). */
  remove(input: { readonly scope: SkillWriterScope; readonly projectRoot: string | null; readonly name: string }): Promise<void>;
  /** Drop a script tool from the `tools:` list of a skill and rewrite its SKILL.md; `removed` is false when the skill did not list it. */
  unlinkTool(input: { readonly name: string; readonly skill: string; readonly scope: SkillWriterScope; readonly projectRoot: string | null }): Promise<{ readonly removed: boolean }>;
  /** Whether a skill of that name exists in the scope. */
  has(name: string, scope: SkillWriterScope, projectRoot: string | null): boolean;
}
