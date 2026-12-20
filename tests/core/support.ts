import { z } from "zod";

export function refusals(schema: z.ZodType, input: unknown): string[] {
  const result = schema.safeParse(input);
  return result.success ? [] : result.error.issues.map((issue) => issue.message);
}

export function refusal(schema: z.ZodType, input: unknown): string | undefined {
  return refusals(schema, input)[0];
}
