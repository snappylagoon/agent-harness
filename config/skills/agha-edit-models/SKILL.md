---
name: agha-edit-models
description: Explains how to read, edit and test the model catalogue (models, providers and links), with the model_catalogue, model_edit and model_test tools.
when_to_use: The person asks to add, remove, hide, rename or reprice a model, change its context window or limits, point a provider at another address, or check that a model or provider is reachable.
loading: on_demand
---
# Editing the model catalogue

Full reference: `docs/MODELS.md`. Plugin: `models` (`packages/plugin-models`). The shipped files are never edited; a person's changes live in their own file `models.user.yaml`, a patch on top.

## Use your tools, not the files

**To read call `model_catalogue`; to change call `model_edit`; to check connectivity call `model_test`.** Do not write `models.user.yaml` yourself.

- `model_catalogue` (no approval) returns the rows with where each value came from (shipped, provider default, link or user). Filter by kind and id. Read before you edit.
- `model_edit` (the person is asked every call and sees the exact ops) takes the same `ops` as the app's Models tab: set, clear, hide, add, remove. A refused op writes nothing and says why.
- `model_test` (the person is asked; it costs no tokens) checks the connection only: that the provider answers and the model is known to it. It does not call the model.

## Three layers

A model row is built from three kinds of row: the **model** (limits, modalities, price), the **provider** (the address, protocol and defaults all its models inherit) and the **link** (one model served by one provider: it may override either). The user file is a **patch layer** on top of all three.

Edit at the **narrowest level** that does the job: a price for one provider is a link patch, not a change to the model; an address for every model of a provider is a provider patch. A `null` value clears a patch and the shipped value shows again.

## Values

- Prices are **per token, as decimal strings** (`"0.000003"`), never numbers per million. Convert, and show the person the per-million figure to confirm.
- Never write, ask for or print an API key. A provider that needs a credential names it with `credential_ref` (the name of a secret or environment variable), never the value.
- Ids are lowercase and as the provider spells them.

## Check it

After an edit read the row again with `model_catalogue`; the model selector shows it at once. Run `model_test` for a new provider or address. A failure names the step that failed (address, credential, model unknown): report that, not a guess.
