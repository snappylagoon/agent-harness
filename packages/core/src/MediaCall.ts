/**
 * One image, video, speech or transcription call over the offerings of a model, modelled on `DecisionCall.ts`: the request and
 * the answer are the OpenRouter wire objects, passed through. The client has already resolved the address, checked the
 * capability and built each binding; this file walks the offerings in order.
 *
 * An offering whose binding serves the call and answers with a retryable error falls to the next offering; any other error,
 * and the last offering's, is the answer. A binding without the method is `unsupported_kind`. Every answer carries the
 * provider it came from (`MediaAnswer`), so a job can be pinned to it.
 */

import type {
  ImageGenerationJobResponse,
  ImageGenerationRequest,
  ImageGenerationResponse,
  SpeechRequest,
  STTResponse,
  VideoGenerationRequest,
  VideoGenerationResponse,
} from "@agent-harness/openrouter";

import { requestError } from "./bindings/Errors";
import type { KindOffering } from "./DecisionCall";
import type { AiCallError } from "./Errors";
import { AiErrorCode } from "./ErrorCodes";
import { isAiCallError } from "./generation/Result";
import { isTranscribeUpload } from "./MediaKinds";
import type { MediaAnswer, MediaBytes, TranscribeRequest } from "./MediaKinds";

/** Tries the offerings in order; `call` answers one, or is `null` when the binding lacks the method. */
async function overOfferings<T>(
  offerings: readonly KindOffering[],
  kind: string,
  call: (offering: KindOffering) => Promise<T | AiCallError> | null,
  signal?: AbortSignal,
): Promise<MediaAnswer<T> | AiCallError> {
  let last: AiCallError | null = null;
  for (const [at, offering] of offerings.entries()) {
    if (signal?.aborted === true) {
      return requestError(AiErrorCode.Canceled, "the call was canceled");
    }
    const pending = call(offering);
    const answer =
      pending === null
        ? requestError(AiErrorCode.UnsupportedKind, `provider '${offering.route.provider.id}' serves no ${kind}`)
        : await pending;
    if (!isAiCallError(answer)) {
      return { result: answer, providerId: offering.route.provider.id, model: offering.wireId };
    }
    last = answer;
    if (!(answer.retryable && at < offerings.length - 1)) {
      return answer;
    }
  }
  return last ?? requestError(AiErrorCode.NoRoute, `no offering can answer this ${kind} call`);
}

type Answer<T> = Promise<MediaAnswer<T> | AiCallError>;

/** One image call: the images of `request` from the first offering that answers. */
export function imageOver(offerings: readonly KindOffering[], request: ImageGenerationRequest, signal?: AbortSignal): Answer<ImageGenerationResponse> {
  return overOfferings(offerings, "image", (o) => o.binding.image?.({ ...request, model: o.wireId }, o.route, signal) ?? null, signal);
}

/** An image job: the provider's job object, as is. */
export function imageJobCreateOver(offerings: readonly KindOffering[], request: ImageGenerationRequest, signal?: AbortSignal): Answer<ImageGenerationJobResponse> {
  return overOfferings(offerings, "image jobs", (o) => o.binding.imageJobCreate?.({ ...request, model: o.wireId }, o.route, signal) ?? null, signal);
}

/** An image job's state; `offerings` is the one offering that created it. */
export function imageJobGetOver(offerings: readonly KindOffering[], jobId: string, signal?: AbortSignal): Answer<ImageGenerationJobResponse> {
  return overOfferings(offerings, "image jobs", (o) => o.binding.imageJobGet?.(jobId, o.route, signal) ?? null, signal);
}

/** A video job: the provider's job object, as is. */
export function videoCreateOver(offerings: readonly KindOffering[], request: VideoGenerationRequest, signal?: AbortSignal): Answer<VideoGenerationResponse> {
  return overOfferings(offerings, "video", (o) => o.binding.videoCreate?.({ ...request, model: o.wireId }, o.route, signal) ?? null, signal);
}

/** A video job's state; `offerings` is the one offering that created it. */
export function videoGetOver(offerings: readonly KindOffering[], jobId: string, signal?: AbortSignal): Answer<VideoGenerationResponse> {
  return overOfferings(offerings, "video", (o) => o.binding.videoGet?.(jobId, o.route, signal) ?? null, signal);
}

/** A finished video job's file; `offerings` is the one offering that created it. */
export function videoContentOver(offerings: readonly KindOffering[], jobId: string, signal?: AbortSignal): Answer<MediaBytes> {
  return overOfferings(offerings, "video", (o) => o.binding.videoContent?.(jobId, o.route, signal) ?? null, signal);
}

/** One speech call: the audio of `request.input` from the first offering that answers. */
export function speechOver(offerings: readonly KindOffering[], request: SpeechRequest, signal?: AbortSignal): Answer<MediaBytes> {
  return overOfferings(offerings, "speech", (o) => o.binding.speech?.({ ...request, model: o.wireId }, o.route, signal) ?? null, signal);
}

/** One transcription call, JSON or multipart: the text of the audio from the first offering that answers. */
export function transcribeOver(offerings: readonly KindOffering[], request: TranscribeRequest, signal?: AbortSignal): Answer<STTResponse> {
  return overOfferings(
    offerings,
    "transcription",
    (o) => {
      const wire: TranscribeRequest = isTranscribeUpload(request)
        ? { ...request, model: o.wireId, fields: { ...request.fields, model: o.wireId } }
        : { ...request, model: o.wireId };
      return o.binding.transcribe?.(wire, o.route, signal) ?? null;
    },
    signal,
  );
}
