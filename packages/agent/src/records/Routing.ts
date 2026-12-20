import { z } from "zod";

export const OFFER_LABEL = /^[a-z0-9][a-z0-9_-]{0,39}$/;

export const AiGraphRouting = {
  Rules: "rules",
  Assistant: "assistant",
} as const;
export type AiGraphRouting = (typeof AiGraphRouting)[keyof typeof AiGraphRouting];
export const AiGraphRoutingSchema = z.enum(AiGraphRouting);

export function aiGraphRoutingLevel(routing: AiGraphRouting): number {
  return Object.values(AiGraphRouting).indexOf(routing);
}

export const AiOfferSchema = z
  .strictObject({
    label: z.string().regex(OFFER_LABEL),
    text: z.string().min(1),
  })
  .readonly();
export type AiOffer = z.infer<typeof AiOfferSchema>;
