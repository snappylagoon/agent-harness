import { z } from "zod";

import { JsonValueSchema, repr, type JsonValue } from "../Base";


const ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const idField = (): z.ZodString => z.string().regex(ID);

export const AiAskSubjectSchema = z
  .strictObject({
    kind: z.string().min(1),
    id: z.string().min(1),
    summary: z.string().default(""),
  })
  .readonly();
export type AiAskSubject = z.infer<typeof AiAskSubjectSchema>;

export const AiAskOptionSchema = z
  .strictObject({
    id: idField(),
    title: z.string().min(1),
    description: z.string().default(""),
  })
  .readonly();
export type AiAskOption = z.infer<typeof AiAskOptionSchema>;

export const AiQuestionKind = {
  Choice: "choice",
  Path: "path",
} as const;
export type AiQuestionKind = (typeof AiQuestionKind)[keyof typeof AiQuestionKind];

export const AiPathKind = { Folder: "folder", File: "file" } as const;
export type AiPathKind = (typeof AiPathKind)[keyof typeof AiPathKind];

export const AiPathParamsSchema = z
  .strictObject({
    kind: z.enum([AiPathKind.Folder, AiPathKind.File]).describe("`folder` or `file`: what the person picks."),
    title: z.string().min(1).optional().describe("The title of the picker, e.g. `Choose the images folder`."),
    default_path: z.string().min(1).optional().describe("Where the picker starts, when you know a likely place."),
  })
  .readonly();
export type AiPathParams = z.infer<typeof AiPathParamsSchema>;

export const AiQuestionSchema = z
  .strictObject({
    id: idField(),
    title: z.string().min(1),
    description: z.string().default(""),
    kind: z
      .enum([AiQuestionKind.Choice, AiQuestionKind.Path])
      .default(AiQuestionKind.Choice)
      .describe("`choice` (default), or `path` to ask for a folder or a file you cannot find (give `params`). Never guess a location: ask."),
    params: AiPathParamsSchema.optional().describe("For `path`: `{ kind: \"folder\" | \"file\", title?, default_path? }`."),
    multiple: z.boolean().default(false),
    required: z.boolean().default(true),
    options: z
      .array(AiAskOptionSchema)
      .readonly()
      .default(() => []),
  })
  .superRefine((question, ctx) => {
    const ids = question.options.map((option) => option.id);
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: "custom", message: `question ${repr(question.id)} has two options with the same id` });
    }
    if (question.kind === AiQuestionKind.Path && question.params === undefined) {
      ctx.addIssue({ code: "custom", message: `question ${repr(question.id)} is a path question: give params.kind (folder or file)` });
    }
    if (question.kind === AiQuestionKind.Path && (question.options.length > 0 || question.multiple)) {
      ctx.addIssue({ code: "custom", message: `question ${repr(question.id)} is a path question: it has no options and takes one path` });
    }
    if (question.kind === AiQuestionKind.Choice && question.params !== undefined) {
      ctx.addIssue({ code: "custom", message: `question ${repr(question.id)}: params belong to a path question` });
    }
  })
  .readonly();
export type AiQuestion = z.infer<typeof AiQuestionSchema>;

export const AiApprovalKind = {
  Tool: "tool",
  Permission: "permission",
} as const;
export type AiApprovalKind = (typeof AiApprovalKind)[keyof typeof AiApprovalKind];
export const AiApprovalKindSchema = z.enum([AiApprovalKind.Tool, AiApprovalKind.Permission]);

export const AiApprovalDuration = {
  Once: "once",
  Turn: "turn",
  Session: "session",
} as const;
export type AiApprovalDuration = (typeof AiApprovalDuration)[keyof typeof AiApprovalDuration];
export const AiApprovalDurationSchema = z.enum([
  AiApprovalDuration.Once,
  AiApprovalDuration.Turn,
  AiApprovalDuration.Session,
]);

const DURATIONS: readonly AiApprovalDuration[] = [
  AiApprovalDuration.Once,
  AiApprovalDuration.Turn,
  AiApprovalDuration.Session,
];

export function durationWidth(duration: AiApprovalDuration): number {
  return DURATIONS.indexOf(duration);
}

const REQUIRED: Readonly<Record<AiApprovalKind, readonly string[]>> = {
  tool: ["tool", "input"],
  permission: ["capability", "scope", "duration"],
};

const askShape = {
  id: idField(),
  title: z.string().min(1),
  description: z.string().default(""),
  subject: AiAskSubjectSchema,
  context: z.record(z.string(), JsonValueSchema).default(() => ({})),
};

export const AiApprovalAskSchema = z
  .strictObject({
    ...askShape,
    kind: z.literal("approval").default("approval"),
    approves: AiApprovalKindSchema,
  })
  .superRefine((ask, ctx) => {
    const missing = REQUIRED[ask.approves].filter((key) => !(key in ask.context));
    if (missing.length > 0) {
      ctx.addIssue({
        code: "custom",
        message: `a ${ask.approves} approval carries ${repr(missing)} in its context`,
      });
      return;
    }
    const asked = ask.context.duration;
    if (asked !== null && asked !== undefined && !AiApprovalDurationSchema.safeParse(asked).success) {
      ctx.addIssue({
        code: "custom",
        message: `duration ${repr(asked)} is not one of ${repr([...DURATIONS])}`,
      });
    }
  })
  .readonly();
export type AiApprovalAsk = z.infer<typeof AiApprovalAskSchema>;

export function aiApprovalTool(ask: AiApprovalAsk): string | null {
  const found = ask.context.tool;
  return typeof found === "string" ? found : null;
}

export function aiApprovalInput(ask: AiApprovalAsk): Record<string, JsonValue> | null {
  const found = ask.context.input;
  return typeof found === "object" && found !== null && !Array.isArray(found) ? found : null;
}

export function aiApprovalAccess(ask: AiApprovalAsk): string | null {
  const found = ask.context.access;
  return typeof found === "string" ? found : null;
}

export function aiApprovalDuration(ask: AiApprovalAsk): AiApprovalDuration | null {
  const asked = ask.context.duration;
  return asked ? AiApprovalDurationSchema.parse(asked) : null;
}

export function askApproval(
  approves: AiApprovalKind,
  options: {
    id: string;
    title: string;
    subject: AiAskSubject;
    context: Record<string, JsonValue>;
    description?: string;
  },
): AiApprovalAsk {
  return AiApprovalAskSchema.parse({
    id: options.id,
    title: options.title,
    description: options.description ?? "",
    subject: options.subject,
    context: options.context,
    approves,
  });
}

export function askPermission(options: {
  id: string;
  capability: string;
  scope: string;
  duration?: AiApprovalDuration;
  title?: string;
  description?: string;
  context?: Record<string, JsonValue>;
}): AiApprovalAsk {
  return askApproval(AiApprovalKind.Permission, {
    id: options.id,
    title: options.title ?? `Allow ${options.capability}: ${options.scope}?`,
    description: options.description ?? "",
    subject: AiAskSubjectSchema.parse({
      kind: "permission",
      id: options.id,
      summary: `${options.capability} ${options.scope}`,
    }),
    context: {
      ...options.context,
      capability: options.capability,
      scope: options.scope,
      duration: options.duration ?? AiApprovalDuration.Once,
    },
  });
}

export const AiQuestionAskSchema = z
  .strictObject({
    ...askShape,
    kind: z.literal("question").default("question"),
    questions: z.array(AiQuestionSchema).min(1).readonly(),
  })
  .superRefine((ask, ctx) => {
    const ids = ask.questions.map((question) => question.id);
    if (new Set(ids).size !== ids.length) {
      ctx.addIssue({ code: "custom", message: "two questions have the same id" });
    }
  })
  .readonly();
export type AiQuestionAsk = z.infer<typeof AiQuestionAskSchema>;

export const AiAskSchema = z.discriminatedUnion("kind", [AiApprovalAskSchema, AiQuestionAskSchema]);
export type AiAsk = z.infer<typeof AiAskSchema>;

export class AiAskTooLarge extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(problems.join("; "));
    this.name = "AiAskTooLarge";
    this.problems = problems;
  }
}

export const AiAskLimitsSchema = z
  .strictObject({
    maxQuestions: z.number().int().min(1).default(5),
    maxOptions: z.number().int().min(0).default(8),
    maxTitle: z.number().int().min(1).default(120),
    maxDescription: z.number().int().min(0).default(500),
    maxCustom: z.number().int().min(1).default(2000),
  })
  .readonly();
export type AiAskLimits = z.infer<typeof AiAskLimitsSchema>;

export function checkAskLimits(limits: AiAskLimits, ask: AiApprovalAsk | AiQuestionAsk): void {
  const problems: string[] = [];

  const text = (where: string, title: string, description: string): void => {
    if (title.length > limits.maxTitle) {
      problems.push(`${where}: the title is over ${limits.maxTitle} characters`);
    }
    if (description.length > limits.maxDescription) {
      problems.push(`${where}: the description is over ${limits.maxDescription} characters`);
    }
  };

  text("the ask", ask.title, ask.description);
  if (ask.kind === "question") {
    if (ask.questions.length > limits.maxQuestions) {
      problems.push(`more than ${limits.maxQuestions} questions`);
    }
    for (const question of ask.questions) {
      text(`question ${repr(question.id)}`, question.title, question.description);
      if (question.options.length > limits.maxOptions) {
        problems.push(`question ${repr(question.id)}: more than ${limits.maxOptions} options`);
      }
      for (const option of question.options) {
        text(`option ${repr(option.id)} of ${repr(question.id)}`, option.title, option.description);
      }
    }
  }
  if (problems.length > 0) {
    throw new AiAskTooLarge(problems);
  }
}
