import { z } from "zod";

import { JsonValueSchema, repr, type JsonValue } from "../Base";

/**
 * What a person can be asked: to approve something, or to answer questions.
 *
 * An ask is a frozen value, so a run that suspends can store it and a run that resumes can read it back. It names what
 * it is about (`subject`) and carries `context`, opaque JSON the asker wants returned with the answer.
 *
 * A question is a title, a description and options. Every question always accepts the person's own answer as text: it is
 * not an option the asker lists and cannot be turned off. A question with no options is a free-text question. `multiple`
 * decides whether the person picks one or any number.
 *
 * Sizes are `AiAskLimits`', checked where the ask is made (`checkAskLimits`), so a platform can tighten them.
 */

const ID = /^[A-Za-z0-9_.:-]{1,128}$/;
const idField = (): z.ZodString => z.string().regex(ID);

/** What an ask is about, in the asker's terms: `{ kind: "tool_call", id: "tu-1", summary: "file_write notes.md" }`. */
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

/** What a question asks for: a choice among options (and the person's own words), or a place on disk. */
export const AiQuestionKind = {
  Choice: "choice",
  /** A folder or a file the person picks (a native dialog where there is one, else typed). The path comes back as the reply's own text. */
  Path: "path",
} as const;
export type AiQuestionKind = (typeof AiQuestionKind)[keyof typeof AiQuestionKind];

/** What a `path` question asks the person to pick. */
export const AiPathKind = { Folder: "folder", File: "file" } as const;
export type AiPathKind = (typeof AiPathKind)[keyof typeof AiPathKind];

/** The params of a `path` question (snake_case: they are what the model writes). */
export const AiPathParamsSchema = z
  .strictObject({
    kind: z.enum([AiPathKind.Folder, AiPathKind.File]).describe("`folder` or `file`: what the person picks."),
    title: z.string().min(1).optional().describe("The title of the picker, e.g. `Choose the images folder`."),
    default_path: z.string().min(1).optional().describe("Where the picker starts, when you know a likely place."),
  })
  .readonly();
export type AiPathParams = z.infer<typeof AiPathParamsSchema>;

/**
 * One question. `multiple` lets the person pick any number of options; otherwise one. A required question must be
 * answered, and the person's own text always counts as an answer. A `path` question (`params` says folder or file) is
 * answered with the path as the person's own text; the person may always decline it (no reply), and the model is told so.
 */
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

/** What an approval is for. The kinds are routed on: each has its own events, its own record and its own words. */
export const AiApprovalKind = {
  /** A tool call, for its exact input. */
  Tool: "tool",
  /** A capability beyond one call: a command, a path, a host. */
  Permission: "permission",
} as const;
export type AiApprovalKind = (typeof AiApprovalKind)[keyof typeof AiApprovalKind];
export const AiApprovalKindSchema = z.enum([AiApprovalKind.Tool, AiApprovalKind.Permission]);

/** How long an approved permission lasts, from narrowest to widest. */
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

/** How wide a duration is: 0 for `once`, 1 for `turn`, 2 for `session`. */
export function durationWidth(duration: AiApprovalDuration): number {
  return DURATIONS.indexOf(duration);
}

// what each kind of approval carries in `context`, so an ask that lacks it is refused where it is made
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

/**
 * Whether something may go ahead: yes or no, with a reason. `approves` says what it is for, and `context` carries what
 * is being approved, exactly (`REQUIRED` says what each kind must carry).
 */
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
      // a duration that is not one is refused here, not when an answer is checked
      ctx.addIssue({
        code: "custom",
        message: `duration ${repr(asked)} is not one of ${repr([...DURATIONS])}`,
      });
    }
  })
  .readonly();
export type AiApprovalAsk = z.infer<typeof AiApprovalAskSchema>;

/** The tool an approval of a call is about, or `null` (a permission is not about a tool). */
export function aiApprovalTool(ask: AiApprovalAsk): string | null {
  const found = ask.context.tool;
  return typeof found === "string" ? found : null;
}

/** The exact input a person approves, for an approval of a call. */
export function aiApprovalInput(ask: AiApprovalAsk): Record<string, JsonValue> | null {
  const found = ask.context.input;
  return typeof found === "object" && found !== null && !Array.isArray(found) ? found : null;
}

/** What the tool can do (`read`, `write`, `delete`, `unknown`), for an approval of a call. */
export function aiApprovalAccess(ask: AiApprovalAsk): string | null {
  const found = ask.context.access;
  return typeof found === "string" ? found : null;
}

/** The longest a yes may hold: what a permission asked for, or a tool call's widest offer. `null`: a call only. */
export function aiApprovalDuration(ask: AiApprovalAsk): AiApprovalDuration | null {
  const asked = ask.context.duration;
  return asked ? AiApprovalDurationSchema.parse(asked) : null;
}

/**
 * The one way an approval is made, whatever it is for. `askPermission` (a capability) is this with its kind's words and
 * context filled in.
 */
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

/**
 * Ask whether the agent may do something beyond one tool call: `capability` (`run_command`, `read_path`, `network`),
 * `scope` (the command, the path, the host) and for how long. What the person sees is exactly these.
 */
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

/** One or more questions. */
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

/** An approval or questions, dispatched on `kind`. */
export const AiAskSchema = z.discriminatedUnion("kind", [AiApprovalAskSchema, AiQuestionAskSchema]);
export type AiAsk = z.infer<typeof AiAskSchema>;

/** An ask over a limit; `problems` lists each. */
export class AiAskTooLarge extends Error {
  readonly problems: readonly string[];

  constructor(problems: readonly string[]) {
    super(problems.join("; "));
    this.name = "AiAskTooLarge";
    this.problems = problems;
  }
}

/** How big an ask may be. The defaults hold a form a person will read; a platform may tighten them. */
export const AiAskLimitsSchema = z
  .strictObject({
    maxQuestions: z.number().int().min(1).default(5),
    maxOptions: z.number().int().min(0).default(8),
    maxTitle: z.number().int().min(1).default(120),
    maxDescription: z.number().int().min(0).default(500),
    /** The person's own text, per question. */
    maxCustom: z.number().int().min(1).default(2000),
  })
  .readonly();
export type AiAskLimits = z.infer<typeof AiAskLimitsSchema>;

/** Throw `AiAskTooLarge` naming everything that is over a limit. */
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
