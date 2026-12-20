import { CLIENT_ERROR_CODES, WireErrorCode, isAgentError } from "@agent-harness/client-sdk";
import type { ReactNode } from "react";
import { toast } from "sonner";

import { isRefusal, messageOf } from "./Errors";


const ERROR_TOAST_MS = 15_000;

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

export const dismissToasts = (): void => {
  toast.dismiss();
};

export const notifyProblem = (message: string, options: { action?: { label: string; onClick: () => void }; onClose?: () => void } = {}): void => {
  toast.error(message, {
    duration: ERROR_TOAST_MS,
    ...(options.action === undefined ? {} : { action: options.action }),
    ...(options.onClose === undefined ? {} : { onDismiss: options.onClose, onAutoClose: options.onClose }),
  });
};
