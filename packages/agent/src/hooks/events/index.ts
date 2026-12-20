/**
 * The registry of hook events, built from the files of this folder: one file per event, each exporting its descriptor
 * (named like the file) and its payload schema. To add an event, add its file and its row here; the guard test fails when a
 * file is missing from this list, a name is spelled twice, or a wire name is not snake_case.
 */
import type { HookEventDescriptor } from "../Descriptor";
import type { HookEventName } from "../Names";

import { ConfigChange } from "./ConfigChange";
import { CwdChanged } from "./CwdChanged";
import { DirectoryAdded } from "./DirectoryAdded";
import { Elicitation } from "./Elicitation";
import { ElicitationResult } from "./ElicitationResult";
import { FileChanged } from "./FileChanged";
import { InstructionsLoaded } from "./InstructionsLoaded";
import { MessageDisplay } from "./MessageDisplay";
import { Notification } from "./Notification";
import { PermissionDenied } from "./PermissionDenied";
import { PermissionRequest } from "./PermissionRequest";
import { PostCompact } from "./PostCompact";
import { PostModelSwitch } from "./PostModelSwitch";
import { PostToolBatch } from "./PostToolBatch";
import { PostToolUse } from "./PostToolUse";
import { PostToolUseFailure } from "./PostToolUseFailure";
import { PreCompact } from "./PreCompact";
import { PreModelSwitch } from "./PreModelSwitch";
import { PreToolUse } from "./PreToolUse";
import { SessionEnd } from "./SessionEnd";
import { SessionApproval } from "./SessionApproval";
import { SessionQuestion } from "./SessionQuestion";
import { SessionStart } from "./SessionStart";
import { Setup } from "./Setup";
import { Stop } from "./Stop";
import { StopFailure } from "./StopFailure";
import { SubagentStart } from "./SubagentStart";
import { SubagentQuestion } from "./SubagentQuestion";
import { SubagentEnd } from "./SubagentEnd";
import { SubagentStop } from "./SubagentStop";
import { TaskCompleted } from "./TaskCompleted";
import { TaskCreated } from "./TaskCreated";
import { TeammateIdle } from "./TeammateIdle";
import { UserPromptExpansion } from "./UserPromptExpansion";
import { UserPromptSubmit } from "./UserPromptSubmit";
import { WorktreeCreate } from "./WorktreeCreate";
import { WorktreeRemove } from "./WorktreeRemove";

const DESCRIPTORS: readonly HookEventDescriptor[] = [
  ConfigChange,
  CwdChanged,
  DirectoryAdded,
  Elicitation,
  ElicitationResult,
  FileChanged,
  InstructionsLoaded,
  MessageDisplay,
  Notification,
  PermissionDenied,
  PermissionRequest,
  PostCompact,
  PostModelSwitch,
  PostToolBatch,
  PostToolUse,
  PostToolUseFailure,
  PreCompact,
  PreModelSwitch,
  PreToolUse,
  SessionStart,
  SessionQuestion,
  SessionApproval,
  SessionEnd,
  Setup,
  Stop,
  StopFailure,
  SubagentStart,
  SubagentQuestion,
  SubagentEnd,
  SubagentStop,
  TaskCompleted,
  TaskCreated,
  TeammateIdle,
  UserPromptExpansion,
  UserPromptSubmit,
  WorktreeCreate,
  WorktreeRemove,
];

/** Every event, by wire name. */
export const HOOK_EVENTS: Readonly<Record<HookEventName, HookEventDescriptor>> = Object.fromEntries(
  DESCRIPTORS.map((descriptor) => [descriptor.name, descriptor]),
) as Record<HookEventName, HookEventDescriptor>;

export { ConfigChange, ConfigChangePayloadSchema } from "./ConfigChange";
export { CwdChanged, CwdChangedPayloadSchema } from "./CwdChanged";
export { DirectoryAdded, DirectoryAddedPayloadSchema } from "./DirectoryAdded";
export { Elicitation, ElicitationPayloadSchema } from "./Elicitation";
export { ElicitationResult, ElicitationResultPayloadSchema } from "./ElicitationResult";
export { FileChanged, FileChangedPayloadSchema } from "./FileChanged";
export { InstructionsLoaded, InstructionsLoadedPayloadSchema } from "./InstructionsLoaded";
export { MessageDisplay, MessageDisplayPayloadSchema } from "./MessageDisplay";
export { Notification, NotificationPayloadSchema } from "./Notification";
export { PermissionDenied, PermissionDeniedPayloadSchema } from "./PermissionDenied";
export { PermissionRequest, PermissionRequestPayloadSchema } from "./PermissionRequest";
export { PostCompact, PostCompactPayloadSchema } from "./PostCompact";
export { PostModelSwitch, PostModelSwitchPayloadSchema } from "./PostModelSwitch";
export { PostToolBatch, PostToolBatchPayloadSchema } from "./PostToolBatch";
export { PostToolUse, PostToolUsePayloadSchema } from "./PostToolUse";
export { PostToolUseFailure, PostToolUseFailurePayloadSchema } from "./PostToolUseFailure";
export { PreCompact, PreCompactPayloadSchema } from "./PreCompact";
export { PreModelSwitch, PreModelSwitchPayloadSchema } from "./PreModelSwitch";
export { PreToolUse, PreToolUsePayloadSchema } from "./PreToolUse";
export { SessionEnd, SessionEndPayloadSchema } from "./SessionEnd";
export { SessionApproval, SessionApprovalPayloadSchema } from "./SessionApproval";
export { SessionQuestion, SessionQuestionPayloadSchema } from "./SessionQuestion";
export { SessionStart, SessionStartPayloadSchema } from "./SessionStart";
export { Setup, SetupPayloadSchema } from "./Setup";
export { Stop, StopPayloadSchema } from "./Stop";
export { StopFailure, StopFailurePayloadSchema } from "./StopFailure";
export { SubagentStart, SubagentStartPayloadSchema } from "./SubagentStart";
export { SubagentStop, SubagentStopPayloadSchema } from "./SubagentStop";
export { TaskCompleted, TaskCompletedPayloadSchema } from "./TaskCompleted";
export { TaskCreated, TaskCreatedPayloadSchema } from "./TaskCreated";
export { TeammateIdle, TeammateIdlePayloadSchema } from "./TeammateIdle";
export { UserPromptExpansion, UserPromptExpansionPayloadSchema } from "./UserPromptExpansion";
export { UserPromptSubmit, UserPromptSubmitPayloadSchema } from "./UserPromptSubmit";
export { WorktreeCreate, WorktreeCreatePayloadSchema } from "./WorktreeCreate";
export { WorktreeRemove, WorktreeRemovePayloadSchema } from "./WorktreeRemove";
