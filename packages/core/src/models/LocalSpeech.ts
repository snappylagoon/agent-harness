/**
 * The local speech provider, built from the speech catalogue (`SpeechCatalogue.ts`, the single source) and layered into whatever catalogue was loaded.
 *
 * Which model files a deployment uses (the shipped ones, a profile in `config/profiles/`, custom files) must not decide whether dictation works.
 * So the `local` provider (protocol `transcribe_cpp`, no credential) and one offering per speech model are not written in any yaml file:
 * `withLocalSpeech` adds them to the parsed files. A file that defines a provider with the id `local` keeps it (the person chose); nothing is added then.
 *
 * Each offering is complete on its own (name and audio-in, text-out settings, no lab card): a model list names an offering by its card when it has
 * one, and a client needs the address `local:<id>` that dictation takes.
 *
 * | files have a provider `local` | result |
 * |---|---|
 * | no | the provider `local` and one named offering per catalogue model are added |
 * | yes | the files unchanged |
 */
import { MODEL_CATALOGUE } from "../SpeechCatalogue";
import { TRANSCRIBE_CPP } from "../bindings/index";
import { AiProviderModelSchema } from "./Catalogue";
import type { ModelFiles } from "./File";
import { parseModelLabs, parseModelProviders } from "./File";

export const LOCAL_SPEECH_PROVIDER_ID = "local";
const SOURCE = "the host's speech catalogue";

/** The window of a speech model is audio, not tokens: a card needs a context length, so it carries the 448-token decoder limit as a placeholder. */
const PLACEHOLDER_WINDOW = 448;
const LAB = "speech";

/** `files` with the local speech provider and its models added, unless they define a provider `local` themselves. */
export function withLocalSpeech(files: ModelFiles): ModelFiles {
  if (files.providers.some((provider) => provider.id === LOCAL_SPEECH_PROVIDER_ID)) {
    return files;
  }
  // The checked parser turns the catalogue into settings, so a wrong row is refused here as in a file; the cards are then folded into the offerings.
  const labs = parseModelLabs(
    JSON.stringify({
      labs: [
        {
          id: LAB,
          name: "Local speech",
          models: MODEL_CATALOGUE.map((entry) => ({
            id: entry.id,
            name: entry.name,
            context_length: PLACEHOLDER_WINDOW,
            architecture: { input_modalities: ["audio"], output_modalities: ["text"] },
            top_provider: { max_completion_tokens: PLACEHOLDER_WINDOW },
            supported_parameters: [],
          })),
        },
      ],
    }),
    SOURCE,
  );
  const parsed = parseModelProviders(
    JSON.stringify({
      providers: [{ id: LOCAL_SPEECH_PROVIDER_ID, protocol: TRANSCRIBE_CPP, connection: {}, models: MODEL_CATALOGUE.map((entry) => ({ id: entry.id, lab_model: `${LAB}/${entry.id}` })) }],
    }),
    SOURCE,
    labs,
  );
  const offerings = parsed.providerModels.map((model) => {
    const card = labs.labModels.find((candidate) => candidate.id === model.labModelId);
    return AiProviderModelSchema.parse({ providerId: model.providerId, id: model.id, name: card?.name, settings: card?.settings, enabled: model.enabled });
  });
  return { ...files, providers: [...files.providers, ...parsed.providers], providerModels: [...files.providerModels, ...offerings] };
}
