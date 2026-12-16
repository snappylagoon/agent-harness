import { CLIENT_ERROR_CODES, WireErrorCode, isAgentError } from "@agent-harness/client-sdk";
import type { ReactNode } from "react";
import { toast } from "sonner";

import { isRefusal, messageOf } from "./Errors";

// Transient messages: what a screen says when a call fails or a small thing succeeds, without a place on the page for it. A failure that the
// person must act on in place (a form field, a refused write) stays an inline Alert; a toast is for what can be dismissed and forgotten.

// Success and info toasts keep Sonner's short default; a failure stays long enough to read, until it is dismissed.
const ERROR_TOAST_MS = 15_000;

/** The text a person should read for a failure, or null when nothing should be said (the person canceled the call). */
export function errorMessage(error: unknown): string | null {
  if (!isAgentError(error)) {
    return messageOf(error);
  }
  if (error.code === CLIENT_ERROR_CODES.aborted) {
    return null;
  }
  if (error.code === CLIENT_ERROR_CODES.network) {
    return "The engine cannot be reached. Check that it is running.";
  }
  if (error.code === CLIENT_ERROR_CODES.heartbeat) {
    return "The connection to the engine went quiet.";
  }
  if (error.code === WireErrorCode.Unauthenticated || error.status === 401) {
    return "The engine did not accept this window's token.";
  }
  if (isRefusal(error)) {
    return "You are not allowed to do that.";
  }
  if (error.code.endsWith("_not_found")) {
    return "That item no longer exists.";
  }
  return error.message;
}

/** Shows a failure as an error toast (a canceled call shows nothing); returns the text shown, or null. */
export function notifyError(error: unknown): string | null {
  const message = errorMessage(error);
  if (message !== null) {
    toast.error(message, { duration: ERROR_TOAST_MS });
  }
  return message;
}

export const notifySuccess = (message: string): void => {
  toast.success(message);
};

export const notifyInfo = (message: string, description?: ReactNode): void => {
  toast(message, { description });
};

/** Removes every toast on screen. */
export const dismissToasts = (): void => {
  toast.dismiss();
};

/** A failure toast with an optional action button (dictation's Retry and Open settings); `onClose` runs when the toast goes away without the action. */
export const notifyProblem = (message: string, options: { action?: { label: string; onClick: () => void }; onClose?: () => void } = {}): void => {
  toast.error(message, {
    duration: ERROR_TOAST_MS,
    ...(options.action === undefined ? {} : { action: options.action }),
    ...(options.onClose === undefined ? {} : { onDismiss: options.onClose, onAutoClose: options.onClose }),
  });
};
