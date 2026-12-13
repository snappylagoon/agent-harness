import { z } from "zod";

/**
 * How a graph routes, and what an assistant is offered.
 *
 * `AiGraphRouting` is one setting, an enum, so an agent definition can hold it and a request can lower it:
 *
 * - `Rules` (the default): the graph's rules and defaults decide, and its offers are inert.
 * - `Assistant`: when the choice is open, a model, through the `assistant_routing` node, picks among the offers.
 *
 * An `AiOffer` is one move the assistant may pick: its `label` is the id it answers with, and `text` is what it reads.
 */
export const OFFER_LABEL = /^[a-z0-9][a-z0-9_-]{0,39}$/;

export const AiGraphRouting = {
  Rules: "rules",
  Assistant: "assistant",
} as const;
export type AiGraphRouting = (typeof AiGraphRouting)[keyof typeof AiGraphRouting];
export const AiGraphRoutingSchema = z.enum(AiGraphRouting);

/** `Rules` < `Assistant`: a request may lower the level, never raise it. */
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
