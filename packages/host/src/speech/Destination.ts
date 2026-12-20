import { DEFAULT_DICTATION_MODEL, SPEECH_BYTES_PER_SAMPLE, SPEECH_FRAME_MS, SPEECH_SAMPLE_RATE } from "@agent-harness/core";

export { DEFAULT_DICTATION_MODEL };

export const SpeechDestination = { Local: "local", RemoteNeedsConsent: "remote_needs_consent", Remote: "remote" } as const;
export type SpeechDestination = (typeof SpeechDestination)[keyof typeof SpeechDestination];

export const SPEECH_FRAME_BYTES = (SPEECH_SAMPLE_RATE * SPEECH_FRAME_MS * SPEECH_BYTES_PER_SAMPLE) / 1000;

export function speechDestination(input: { readonly local: boolean; readonly consented: boolean }): SpeechDestination {
  if (input.local) {
    return SpeechDestination.Local;
  }
  return input.consented ? SpeechDestination.Remote : SpeechDestination.RemoteNeedsConsent;
}

export function isLocalAddress(address: string): boolean {
  return address.split(":", 1)[0] === "local";
}

export function localModelId(address: string): string {
  return address.slice(address.indexOf(":") + 1);
}
