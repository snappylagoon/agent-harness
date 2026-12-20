import { MODEL_CATALOGUE } from "../SpeechCatalogue";
import { TRANSCRIBE_CPP } from "../bindings/index";
import { AiProviderModelSchema } from "./Catalogue";
import type { ModelFiles } from "./File";
import { parseModelLabs, parseModelProviders } from "./File";

export const LOCAL_SPEECH_PROVIDER_ID = "local";
const SOURCE = "the host's speech catalogue";

const PLACEHOLDER_WINDOW = 448;
const LAB = "speech";

export function withLocalSpeech(files: ModelFiles): ModelFiles {
  if (files.providers.some((provider) => provider.id === LOCAL_SPEECH_PROVIDER_ID)) {
    return files;
  }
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
