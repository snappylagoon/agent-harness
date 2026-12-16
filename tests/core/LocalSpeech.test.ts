import { describe, expect, test } from "bun:test";

import { MODEL_CATALOGUE } from "@agent-harness/core/SpeechCatalogue";
import { EMPTY_MODEL_FILES, parseModelFiles } from "@agent-harness/core/models/File";
import { LOCAL_SPEECH_PROVIDER_ID, withLocalSpeech } from "@agent-harness/core/models/LocalSpeech";
import { TRANSCRIBE_CPP } from "@agent-harness/core/bindings/index";

// The local speech provider is built from the speech catalogue and layered into any loaded catalogue (models/LocalSpeech.ts).

const text = (value: object) => ({ text: JSON.stringify(value), source: "test.yaml" });
const OTHER = parseModelFiles(text({ labs: [] }), text({ providers: [{ id: "ollama", protocol: "ollama", connection: { base_url: "http://localhost:11434" }, model_source: "discovered", models: [] }] }));
const OWN_LOCAL = parseModelFiles(text({ labs: [] }), text({ providers: [{ id: "local", protocol: TRANSCRIBE_CPP, connection: {}, models: [] }] }));

describe("withLocalSpeech", () => {
  test.each([["empty files", EMPTY_MODEL_FILES], ["files with no local entries (an old profile)", OTHER]])("%s get the provider and one named offering per catalogue model", (_name, files) => {
    const layered = withLocalSpeech(files);
    expect(layered.providers.find((provider) => provider.id === LOCAL_SPEECH_PROVIDER_ID)).toMatchObject({ protocol: TRANSCRIBE_CPP, enabled: true });
    const offered = layered.providerModels.filter((model) => model.providerId === LOCAL_SPEECH_PROVIDER_ID);
    expect(offered.map((model) => model.id)).toEqual(MODEL_CATALOGUE.map((entry) => entry.id));
    expect(offered.map((model) => model.name)).toEqual(MODEL_CATALOGUE.map((entry) => entry.name));
    expect(offered.every((model) => model.labModelId === undefined)).toBe(true);
    expect(layered.providers.length).toBe(files.providers.length + 1);
  });

  test("a file that defines its own provider local is left alone", () => {
    expect(withLocalSpeech(OWN_LOCAL)).toBe(OWN_LOCAL);
  });
});
