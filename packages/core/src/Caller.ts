import { z } from "zod";

export const AiCallerKind = {
  User: "user",
  Service: "service",
} as const;
export type AiCallerKind = (typeof AiCallerKind)[keyof typeof AiCallerKind];

export const AiCallerKindSchema = z.enum([AiCallerKind.User, AiCallerKind.Service]);

export const AiCallerSchema = z
  .strictObject({
    id: z.string().min(1),
    name: z.string().nullable().default(null),
    kind: AiCallerKindSchema.default(AiCallerKind.User),
  })
  .readonly();
export type AiCaller = z.infer<typeof AiCallerSchema>;
