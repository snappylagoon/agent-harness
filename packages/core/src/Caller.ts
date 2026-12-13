import { z } from "zod";

/**
 * Who a request is on behalf of: the authenticated person (or service) the platform knows, never one a callback types
 * in. Internal: never sent to a model provider.
 */
export const AiCallerKind = {
  /** A person, signed in: someone who can say yes. */
  User: "user",
  /** A trigger, a schedule, another system: nobody is there. */
  Service: "service",
} as const;
export type AiCallerKind = (typeof AiCallerKind)[keyof typeof AiCallerKind];

export const AiCallerKindSchema = z.enum([AiCallerKind.User, AiCallerKind.Service]);

/** Who a thing was made for. `id` is a string whose format (an email, a uuid, a subject) is the platform's to choose. */
export const AiCallerSchema = z
  .strictObject({
    id: z.string().min(1),
    name: z.string().nullable().default(null),
    kind: AiCallerKindSchema.default(AiCallerKind.User),
  })
  .readonly();
export type AiCaller = z.infer<typeof AiCallerSchema>;
