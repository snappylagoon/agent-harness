---
name: agha-edit-models
description: Reads, edits and tests the model catalogue with the model_catalogue and model_edit tools.
when_to_use: The person asks to add, remove, hide, rename or reprice a model, change its limits, point a provider at another address, or check that a model or provider is reachable.
loading: on_demand
---
Context: the person wants to change the model catalogue. Reference: `docs/MODELS.md`. Shipped files are never edited. A person's changes live in `models.user.yaml`.

## Tools

Do not write `models.user.yaml` yourself.

1. `model_catalogue`: read rows and where each value came from. Read before you edit.
2. `model_edit` with `op` `edit` (default): change with `ops` (upsert, unset, hide, reset). The person sees the ops and approves. A refused op writes nothing.
3. `model_edit` with `op` `test`: check that the provider answers and knows the model. It costs no tokens.

## Layers

A row has three parts: the model (limits, price), the provider (address, defaults), and the link (one model on one provider).

Edit the narrowest part:

- A price for one provider: the link.
- An address for all models of a provider: the provider.

`null` clears a patch.

## Values

- Prices are per token, as decimal strings (`"0.000003"`). Show the per-million price to the person.
- Never write or print an API key. Use `credential_ref` (a secret name).
- Ids are lowercase, as the provider spells them.

## Check

Read the row again. Run `model_edit` op `test` for a new provider. Report the failing step, not a guess.
