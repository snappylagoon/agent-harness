import { z } from "zod";

/** The messages of every issue a schema reports for `input`, or `[]` when it is accepted. */
export function refusals(schema: z.ZodType, input: unknown): string[] {
  const result = schema.safeParse(input);
  return result.success ? [] : result.error.issues.map((issue) => issue.message);
}

/** The first refusal, or `undefined` when `input` is accepted. */
export function refusal(schema: z.ZodType, input: unknown): string | undefined {
  return refusals(schema, input)[0];
}
