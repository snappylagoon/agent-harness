export type SkillWriterScope = "user" | "project";

export interface ISkillWriterService {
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
  remove(input: { readonly scope: SkillWriterScope; readonly projectRoot: string | null; readonly name: string }): Promise<void>;
  unlinkTool(input: { readonly name: string; readonly skill: string; readonly scope: SkillWriterScope; readonly projectRoot: string | null }): Promise<{ readonly removed: boolean }>;
  has(name: string, scope: SkillWriterScope, projectRoot: string | null): boolean;
}
