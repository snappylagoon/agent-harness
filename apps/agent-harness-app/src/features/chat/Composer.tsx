import { useLocalization } from "@agent-harness/i18n/react";
import { useTypingReporter } from "../notifications/Presence";
import { useDisplayFormat } from "../localization/DisplayFormat";
import { ArrowUpIcon, ArrowUpRightIcon, FileIcon, XIcon } from "lucide-react";
import { Suspense, lazy, useCallback, useEffect, useMemo, useReducer, useRef, useState } from "react";
import { useSkillList, useUserPromptList } from "./Menus";
import { FileKindIcon } from "../kinds/FileKindIcon";
import type { ClipboardEvent, KeyboardEvent, MouseEvent, RefObject } from "react";

import { ProblemAlert } from "@/components/ProblemAlert";
import { Attachment, AttachmentAction, AttachmentActions, AttachmentContent, AttachmentDescription, AttachmentGroup, AttachmentMedia, AttachmentTitle } from "@/components/ui/attachment";
import { useSidebar } from "@/components/ui/sidebar";
import { InputGroup, InputGroupAddon, InputGroupButton, InputGroupTextarea } from "@/components/ui/input-group";
import { useClient } from "../../client/ClientProvider";
import { messageOf } from "../../lib/Errors";
import { native } from "../../native/Native";
import { notifyError, notifyInfo } from "../../lib/Toast";
import { APP_VERSION } from "../../lib/Version";
import { navigate, pathFor } from "../../router/Router";
import { SESSION_ROUTE } from "../../screens/sessions/paths";
import { splitPicked } from "../files/Uploads";
import { menuPoint } from "../sidebar/RowContextMenu";
import { Tip, TooltipGroup } from "../sidebar/Tip";
import { useTheme } from "../theme/ThemeProvider";
import { performClientAction } from "./ClientActions";
import type { ActionEnv, PlusSub } from "./ClientActions";
import { ComposerContextMenu } from "./ComposerContextMenu";
import { CouncilComposerControls, useCouncilComposer } from "../council/CouncilComposer";
import { councilRosterCommand } from "../council/Council";
import { useStartCouncil } from "../council/useStartCouncil";
import type { CouncilAsk } from "../council/Council";
import { COUNCIL_ID, COUNCIL_QUESTION_LIMIT, COUNCIL_SESSION_TYPE } from "../council/CouncilBindings";
import type { AskAnswer } from "./ComposerContextMenu";
import type { OpenAsk } from "./ComposerContextMenuAsk";
import { MENU_IDLE, MenuEventType, reduceMenu } from "./ComposerContextMenuState";
import { ComposerMenu } from "./ComposerMenu";
import { ComposerSelectionMenu } from "./ComposerSelectionMenu";
import { SELECTION_MENU_CLOSED, SelectionMenuEventType, reduceSelectionMenu } from "./ComposerSelectionMenuState";
import type { SelectionRange } from "./ComposerSelectionMenuState";
import { EditEventType, EditKind, EnterAction, PendingKind, PendingEventType, controlsOf, enterActionOf, phaseOf, reducePending, textAfterEnd } from "./ComposerState";
import type { EditEvent } from "./ComposerState";
import { usePane } from "../layout/PaneContext";
import { WhilePaneVisible } from "../layout/PaneGeometry";
import { removeAttachmentById, removeAttachmentToken } from "../editor/AttachmentTokens";
import type { ComposerBoxHandle } from "../editor/Controller";
import { useFlag } from "../settings/Flags";
import { attachmentTokensFor, placeTokens } from "./ComposerTokens";
import { DictationButton } from "../dictation/DictationButton";
import { InterimPill } from "../dictation/InterimPill";
import { useDictation } from "../dictation/useDictation";
import { FOOTER_END, FOOTER_ROW, FOOTER_START } from "./ComposerCompact";
import { AttachmentThumbnail, useAttachmentUrls } from "./AttachmentPreview";
import { PreviewShape, previewEntries } from "./AttachmentPreviewState";
import { ContextMeter } from "./ContextMeter";
import { FolderPathNotices } from "./FolderPathNotices";
import { ComposerStatusRow } from "./ComposerStatusRow";
import { useFolderPaths } from "./useFolderPaths";
import { PermissionSelector } from "./PermissionSelector";
import { ComposerModal, ComposerModalKind } from "./ComposerModals";
import { ModelSelector } from "./ModelSelector";
import type { DraftHarness, DraftModel } from "../models/Offerings";
import { RowKind } from "./PickerEntries";
import type { PickerRow } from "./PickerEntries";
import { boxKey, boxLifetime, boxSendStore, readBox, readBoxEdit, sameBox, sendBox, updateBoxEdit, useBox, useBoxEdit, useBoxSend, writeBox } from "../../modules/ComposerApi";
import type { ComposerStash } from "../../modules/ComposerApi";
import { classifyPaste, fileBlockReason, PasteDecisionKind, pastedTextOf, snapshotPaste, stageFile } from "./ComposerPaste";
import { fileKey, reusedReceiptOf, reusedSessionFile, SendKind, SendStep } from "./SendSteps";
import type { ReusedFileReceipt } from "./SendSteps";
import { PastedTextPreview, PreviewKind } from "./PastedTextPreview";
import type { Preview } from "./PastedTextPreview";
import { useOfferings } from "../models/Offerings";
import { choiceOf as modelChoiceOf } from "./Settings";
import { PickerKey, choiceOf, ChoiceKind, commandInDraft, insertToken, PickerTrigger } from "./PickerState";
import { BannerEventType, NO_BANNER, reduceBanner, visibleAlert } from "./ComposerBanner";
import { NO_POPUP, PopupEventType, PopupKind, plusOf, reducePopup } from "./ComposerPopup";
import type { Popup } from "./ComposerPopup";
import { PlusEventType } from "./PlusMenuState";
import type { PlusEvent } from "./PlusMenuState";
import { leaseLost } from "./QueueMachines";
import { QueueMenu } from "./QueueMenu";
import { MessageAttachmentCard } from "../attachments/MessageAttachmentCard";
import { attachmentsOf } from "../attachments/MessageAttachments";
import type { Dict } from "../../lib/Json";
import { openSubAgentMenu } from "../subagents";
import { LineKind, decideLine } from "./RunCommand";
import type { Started } from "./RunCommand";
import { ConfirmKind, FeedbackKind, RunEnd, useRunCommand } from "./useRunCommand";
import { registerSubagentsMenu } from "./ClientActions";
import { ComposerStop } from "./StopButton";
import { usePicker } from "./usePicker";
import { CatalogueStatus, PillKind, promptLinkToken, referencesForSend, skillLinkToken } from "../editor/ReferenceTokens";
import type { ReferenceCatalogue } from "../editor/ReferenceTokens";
import { SendDelivery } from "../../slots/Slots";
import type { ComposerSlotContext } from "../../slots/Slots";
import { queueTiming, useQueue } from "./useQueue";


const RunConfirm = lazy(() => import("./RunDialogs").then((module) => ({ default: module.RunConfirm })));
const ComposerCodeMirror = lazy(() => import("./ComposerCodeMirror"));
const HelpDialog = lazy(() => import("./RunDialogs").then((module) => ({ default: module.HelpDialog })));

type Chip = { readonly id: string; readonly file: File };


export type ComposerProps = {
  readonly sessionId: string | null;
  readonly projectId?: string | null;
  readonly timelineId?: string | null;
  readonly contextWindow?: number | null;
  readonly contextRoute?: string | null;
  readonly labels: Readonly<Record<string, string>> | undefined;
  readonly running: boolean;
  readonly onSend: ComposerSlotContext["send"];
  readonly onFirstCouncil?: (ask: CouncilAsk) => Promise<void>;
  readonly onStop?: () => void;
  readonly onViewAttachments?: () => void;
  readonly onStarted?: (started: Started) => void;
  readonly onOpenSettings?: () => void;
  readonly lastTurnId?: string | null;
  readonly onTestChatMessages?: () => void;
  readonly onEditLast?: () => void;
  readonly draftModel?: DraftModel;
  readonly draftHarness?: DraftHarness;
  readonly autoFocus?: boolean;
  readonly ask?: OpenAsk | null;
  readonly onAnswer?: (ask: OpenAsk, answer: AskAnswer) => Promise<void>;
  readonly sessionType?: string | null;
  readonly onSessionTypeChange?: (type: typeof COUNCIL_SESSION_TYPE | null) => void;
  /** Filled with a function that saves unsaved Council member edits; false means they could not be saved. */
  readonly councilFlush?: { current: (() => Promise<boolean>) | null };
};

export const READ_ONLY_NOTE = "Read-only: this session is focused in another pane";

export function Composer({ sessionId, projectId = null, timelineId = null, contextWindow = null, contextRoute = null, labels, running, onSend, onFirstCouncil, onStop, onViewAttachments, onStarted, onOpenSettings, lastTurnId = null, onTestChatMessages, onEditLast, draftModel, draftHarness, autoFocus, ask = null, onAnswer, sessionType = null, onSessionTypeChange, councilFlush }: ComposerProps) {
  const { engine } = useLocalization();
  const display = useDisplayFormat();
  const boxId = boxKey(sessionId ?? undefined);
  const hostBox = useBox(boxId);
  const draft = hostBox.draft;
  const setDraft = useCallback((text: string): void => writeBox(boxId, { draft: text, files: readBox(boxId).files }), [boxId]);
  const stopTyping = useTypingReporter(sessionId, draft);
  const chips = hostBox.files.map((file) => ({ id: fileKey(file), file }));
  const setChips = (next: readonly Chip[] | ((current: readonly Chip[]) => readonly Chip[])): void => {
    const current = readBox(boxId);
    const files = (typeof next === "function" ? next(current.files.map((file) => ({ id: fileKey(file), file }))) : next).map((chip) => chip.file);
    writeBox(boxId, { ...current, files });
  };
  const imageUrls = useAttachmentUrls(chips);
  const [pasteNotice, setPasteNotice] = useState<string | null>(null);
  const folderPaths = useFolderPaths(sessionId);
  useEffect(() => { const timer = setTimeout(() => folderPaths.suggest(draft), 250); return () => clearTimeout(timer); }, [draft, folderPaths.suggest]);
  const forgetFolderNotices = folderPaths.reset;
  const [previewState, setPreview] = useState<Preview>({ kind: PreviewKind.Closed });
  const preview = previewState.kind === PreviewKind.Text ? previewState.file : null;
  const composing = useRef(false);
  const offerings = useOfferings();
  const model = draftModel?.value.model ?? modelChoiceOf(labels).model;
  const continuousCouncil = sessionType === COUNCIL_SESSION_TYPE;
  const council = useCouncilComposer(sessionId, model, continuousCouncil);
  const councilOpen = council.available && council.setup !== null;
  const capabilities = offerings.data?.find((one) => one.address === model)?.capabilities;
  const blocked = hostBox.files.map((file) => fileBlockReason(file, capabilities, hostBox.files)).find((reason) => reason !== null);
  const [selectionMenu, sendSelectionMenu] = useReducer(reduceSelectionMenu, SELECTION_MENU_CLOSED);
  useEffect(() => { setPreview({ kind: PreviewKind.Closed }); setPasteNotice(null); forgetFolderNotices(); composing.current = false; sendSelectionMenu({ type: SelectionMenuEventType.Reset }); }, [boxId, forgetFolderNotices]);
  const [dragging, setDragging] = useState(false);
  const [localPending, dispatch] = useReducer(reducePending, null);
  const sending = useBoxSend(boxId);
  const pending = sending.kind === SendKind.Creating || sending.kind === SendKind.Attaching || sending.kind === SendKind.Starting ? running ? PendingKind.Queue : PendingKind.Send : localPending;
  const edit = useBoxEdit(boxId);
  const dispatchEdit = useCallback((event: EditEvent<ComposerStash>) => updateBoxEdit(boxId, event), [boxId]);
  const [banner, sendBanner] = useReducer(reduceBanner, NO_BANNER);
  const codemirror = useFlag("composerCodemirror");
  const box = useRef<ComposerBoxHandle | null>(null);
  const activeBox = useRef(boxId);
  activeBox.current = boxId;
  useEffect(() => { dispatch({ type: PendingEventType.Failed }); }, [boxId]);
  const client = useClient();
  const theme = useTheme();
  const sidebar = useSidebar();
  const [popup, sendPopup] = useReducer(reducePopup, NO_POPUP);
  const plus = plusOf(popup);
  const dispatchPlus = (event: PlusEvent): void => sendPopup({ type: PopupEventType.Plus, event });
  const openPopup = (next: Exclude<Popup, { readonly kind: typeof PopupKind.None }>): void => sendPopup({ type: PopupEventType.Open, popup: next });
  const meterOpen = (open: boolean): void => {
    if (open) openPopup({ kind: PopupKind.Meter });
    else sendPopup({ type: PopupEventType.Close, kind: PopupKind.Meter });
  };
  const [queueExpanded, setQueueExpanded] = useState(true);
  const [anchor, setAnchor] = useState<HTMLElement | null>(null);
  const queue = useQueue(sessionId, { editing: edit.kind === EditKind.Editing ? { requestId: edit.requestId, leaseId: edit.leaseId } : null });
  useEffect(() => {
    if (queue.total === 0) setQueueExpanded(true);
  }, [queue.total]);
  const phase = phaseOf(running, (edit.kind === EditKind.Editing || blocked === undefined) && draft.trim() !== "", pending, edit, blocked === undefined && chips.length > 0);
  const controls = controlsOf(phase, running);
  const editing = edit.kind === EditKind.Editing ? edit : null;
  const editedEntry = editing === null ? undefined : queue.queued.find((item) => item.entry.id === editing.requestId)?.entry;
  const editedAttachments = editedEntry === undefined ? [] : attachmentsOf(editedEntry.content as unknown as Dict);

  const endEdit = (end: Exclude<EditEventType, typeof EditEventType.Begin | typeof EditEventType.Request | typeof EditEventType.Refused>): void => {
    if (editing === null) {
      return;
    }
    const currentEdit = readBoxEdit(boxId);
    if (currentEdit.kind !== EditKind.Editing || currentEdit.leaseId !== editing.leaseId) return;
    if (activeBox.current === boxId) sendBanner({ type: BannerEventType.Cleared });
    const current = readBox(boxId);
    // A lost lease leaves the edited text in the normal draft, which does not hold the queued message's files.
    const edited = end === EditEventType.Lost ? editedAttachments.reduce((text, one) => removeAttachmentById(text, one.fileId), current.draft) : current.draft;
    writeBox(boxId, { draft: textAfterEnd(end, edited, editing.stash.text), files: [...editing.stash.files, ...current.files] });
    dispatchEdit({ type: end });
  };

  const startEdit = async (requestId: string): Promise<void> => {
    if (edit.kind !== EditKind.None || pending !== null) {
      return;
    }
    dispatchEdit({ type: EditEventType.Request, requestId });
    const lifetime = boxLifetime(boxId);
    const started = await queue.beginEdit(requestId);
    if (started === null) {
      const current = readBoxEdit(boxId);
      if (sameBox(boxId, lifetime) && current.kind === EditKind.Beginning && current.requestId === requestId) dispatchEdit({ type: EditEventType.Refused });
      return;
    }
    const waiting = readBoxEdit(boxId);
    if (!sameBox(boxId, lifetime) || waiting.kind !== EditKind.Beginning || waiting.requestId !== requestId) {
      await queue.cancel(requestId, started.leaseId).catch(() => undefined);
      return;
    }
    const current = readBox(boxId);
    dispatchEdit({ type: EditEventType.Begin, requestId, leaseId: started.leaseId, stash: { text: current.draft, files: current.files } });
    setDraft(started.text);
    setChips([]);
    sendBanner({ type: BannerEventType.Cleared });
    if (activeBox.current === boxId) box.current?.focus();
  };

  const save = async (delivery: SendDelivery = SendDelivery.Queue): Promise<void> => {
    if (editing === null) {
      return;
    }
    dispatch({ type: PendingEventType.BeginSave });
    try {
      await queue.commit(editing.requestId, editing.leaseId, draft.trim(), delivery === SendDelivery.Steer ? { steer: true } : undefined);
      endEdit(EditEventType.Saved);
      if (activeBox.current === boxId) dispatch({ type: PendingEventType.Answered });
    } catch (error) {
      if (activeBox.current === boxId) dispatch({ type: PendingEventType.Failed });
      if (leaseLost(error)) {
        endEdit(EditEventType.Lost);
        sendBanner({ type: BannerEventType.Lost });
      } else {
        notifyError(error);
      }
    }
  };

  const cancelEdit = async (): Promise<void> => {
    if (editing === null) {
      return;
    }
    try {
      await queue.cancel(editing.requestId, editing.leaseId);
    } catch {
    }
    endEdit(EditEventType.Cancelled);
  };

  const leaseKey = editing === null ? null : `${editing.requestId}/${editing.leaseId}`;
  useEffect(() => registerSubagentsMenu(openSubAgentMenu), []);

  useEffect(() => {
    if (editing === null) {
      return undefined;
    }
    let lostHandled = false;
    const timer = setInterval(() => {
      queue.renew(editing.requestId, editing.leaseId).then(() => sendBanner({ type: BannerEventType.Renewed }), (error: unknown) => {
        if (leaseLost(error)) {
          if (lostHandled) {
            return;
          }
          lostHandled = true;
          endEdit(EditEventType.Lost);
          sendBanner({ type: BannerEventType.Lost });
        } else {
          sendBanner({ type: BannerEventType.RenewFailed, message: messageOf(error) });
        }
      });
    }, queueTiming.renewMs);
    return () => clearInterval(timer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [leaseKey]);

  const readOnly = usePane().readOnly;
  const dictation = useDictation(sessionId, box, { draft, getDraft: () => readBox(boxId).draft, setDraft, readOnly, ...(onOpenSettings === undefined ? {} : { onOpenSettings }) });

  const openModal = (modal: ComposerModalKind, adding = false): void => openPopup({ kind: PopupKind.Modal, modal, ...(adding ? { adding } : {}) });

  const env: ActionEnv = {
    sessionId,
    lastTurnId,
    go: navigate,
    focusComposer: () => box.current?.focus(),
    ...(sessionId === null ? {} : { openQueue: () => {
      if (queue.total === 0) {
        notifyInfo("Nothing is waiting in the queue.");
        return;
      }
      setQueueExpanded(true);
      sendPopup({ type: PopupEventType.Close, kind: popup.kind });
    }, openContext: () => openPopup({ kind: PopupKind.Meter }) }),
    ...(onOpenSettings === undefined ? {} : { openSettings: onOpenSettings }),
    ...(onViewAttachments === undefined ? {} : { openAttachments: onViewAttachments }),
    ...(onTestChatMessages === undefined ? {} : { testChatMessages: onTestChatMessages }),
    ...(onEditLast === undefined ? {} : { editLastMessage: onEditLast }),
    attachFiles: () => void pick(),
    openPlus: (sub: PlusSub) => dispatchPlus({ type: PlusEventType.Opened, sub }),
    openModal,
    showHelp: (search: string) => openPopup({ kind: PopupKind.Help, search }),
    setTheme: theme.setChoice,
    nextTheme: () => theme.setChoice(theme.resolved === "dark" ? "light" : "dark"),
    toggleSidebar: sidebar.toggleSidebar,
    version: APP_VERSION,
    workspace: async () => (sessionId === null ? null : (await client.sessions.workspace.get({ sessionId })).path),
    showFolder: (path) => native.openPath(path),
    copy: (text) => void navigator.clipboard?.writeText(text).catch(() => undefined),
  };
  const envRef = useRef(env);
  envRef.current = env;
  const perform = useCallback((action: string, args: Readonly<Record<string, unknown>>) => performClientAction(action, args, envRef.current), []);
  const runner = useRunCommand({ sessionId, onStarted: (started) => onStarted?.(started), perform });
  const alert = visibleAlert(banner, runner.feedback.kind === FeedbackKind.Problem ? { title: runner.feedback.title, message: runner.feedback.message } : null);

  const add = (picked: readonly (File | string)[]): void => {
    if (readOnly) return;
    const { files, unreadable } = splitPicked(picked);
    if (unreadable.length > 0) {
      notifyInfo(`This build cannot read a file from its path (${unreadable.join(", ")}). Drop the file on the message box instead.`);
    }
    const staged = files.map(stageFile);
    const tokens = codemirror && editing === null ? attachmentTokensFor(readBox(boxId).files.length, staged) : [];
    setChips((current) => [...current, ...staged.map((file) => ({ id: fileKey(file), file }))]);
    const placed = placeTokens(box.current, readBox(boxId).draft, tokens);
    if (placed !== null) setDraft(placed);
    if (editing !== null && files.length > 0) setPasteNotice("Files are kept with your normal draft when this queued-message edit ends; Save changes only its text.");
  };

  const reuseSessionFile = useCallback((receipt: ReusedFileReceipt): { readonly number: number; readonly id: string; readonly name: string } => {
    const current = readBox(boxId);
    const existing = current.files.findIndex((file) => reusedReceiptOf(file)?.id === receipt.id);
    if (existing >= 0) {
      const held = current.files[existing]!;
      return { number: existing + 1, id: fileKey(held), name: held.name };
    }
    const staged = reusedSessionFile(receipt);
    writeBox(boxId, { ...current, files: [...current.files, staged] });
    return { number: current.files.length + 1, id: fileKey(staged), name: staged.name };
  }, [boxId]);

  const removeChip = (id: string): void => {
    const current = readBox(boxId);
    const position = current.files.findIndex((file) => fileKey(file) === id);
    if (position < 0) return;
    const nextDraft = codemirror ? removeAttachmentToken(removeAttachmentById(current.draft, id), position + 1) : current.draft;
    writeBox(boxId, { draft: nextDraft, files: current.files.filter((_, at) => at !== position) });
  };

  const onEditorText = (text: string, caret: number): void => {
    runner.clearFeedback();
    picker.onText(text, caret);
  };

  const pick = async (): Promise<void> => {
    if (readOnly) return;
    const lifetime = boxLifetime(boxId);
    const picked = await native.pickFiles();
    if (sameBox(boxId, lifetime)) add(picked);
  };

  const messageReferences = (text: string) =>
    referencesForSend(
      text,
      known,
      box.current?.editor?.pills(PillKind.Skill).map((pill) => pill.id),
      box.current?.editor?.pills(PillKind.Prompt).map((pill) => pill.id),
    );

  const saveCouncilRoster = async (): Promise<boolean> => {
    if (sessionId === null || council.setup?.roster == null || !council.ready) return false;
    dispatch({ type: PendingEventType.BeginCommand });
    let saved = false;
    try {
      const result = await client.commands.run(councilRosterCommand(sessionId, council.setup.roster));
      if (result.kind !== "action" || !result.ok) throw new Error(result.kind === "action" ? result.message : "Unable to save Council members.");
      saved = true;
      if (activeBox.current === boxId) council.reset();
    } catch (error) {
      notifyError(error);
    } finally {
      if (activeBox.current === boxId) dispatch({ type: saved ? PendingEventType.Answered : PendingEventType.Failed });
    }
    return saved;
  };

  useEffect(() => {
    if (councilFlush === undefined) return;
    councilFlush.current = continuousCouncil && sessionId !== null
      ? async () => {
        if (!council.unsaved) return true;
        if (!council.ready) { notifyInfo("Finish the Council members before regenerating."); return false; }
        return await saveCouncilRoster();
      }
      : null;
  });

  const startCouncilSession = useStartCouncil();
  const sendCouncil = async (question: string): Promise<void> => {
    const setup = council.setup;
    if (setup?.roster == null || !council.ready || question === "") return;
    if (question.length > COUNCIL_QUESTION_LIMIT) {
      notifyInfo(`Council questions can be up to ${COUNCIL_QUESTION_LIMIT} characters.`);
      return;
    }
    if (chips.length > 0) {
      notifyInfo("Remove uploads before sending to Council. You can share workspace files with @ references.");
      return;
    }
    const before = readBox(boxId).draft;
    const request = { id: setup.id, focus: question, roster: setup.roster, references: messageReferences(question) };
    dispatch({ type: PendingEventType.BeginCommand });
    let end: RunEnd = RunEnd.CommandFailed;
    try {
      if (sessionId === null) {
        if (onFirstCouncil === undefined) return;
        await onFirstCouncil(request);
      } else {
        const workspace = await client.sessions.workspace.get({ sessionId }).then((found) => found.path, () => null);
        navigate(pathFor(SESSION_ROUTE, { id: await startCouncilSession(request, { workspace }) }));
      }
      end = RunEnd.Done;
      if (readBox(boxId).draft === before) setDraft("");
      if (activeBox.current === boxId) council.reset();
    } catch (error) {
      notifyError(error);
    } finally {
      if (activeBox.current === boxId) dispatch({ type: end === RunEnd.Done ? PendingEventType.Answered : PendingEventType.Failed });
    }
  };

  const submit = async (override?: string, keepDraft = false, delivery: SendDelivery = SendDelivery.Queue): Promise<void> => {
    if (readOnly || (editing === null && blocked !== undefined)) {
      return;
    }
    const text = (override ?? draft).trim();
    const action = enterActionOf(override === undefined ? phase : phaseOf(running, true, pending, edit));
    if (action === EnterAction.None) {
      return;
    }
    if (action === EnterAction.Save) {
      await save(delivery);
      return;
    }
    picker.close();
    const decision = decideLine(text);
    if (decision.kind === LineKind.Run && council.available && (sessionId !== null || onFirstCouncil !== undefined)
      && decision.line.name === COUNCIL_ID) {
      runner.clearFeedback();
      council.open();
      if (!keepDraft) {
        const current = decideLine(draft.trim());
        if (override === undefined) setDraft(decision.line.arguments);
        else if (current.kind === LineKind.Run && COUNCIL_ID.startsWith(current.line.name)) setDraft(current.line.arguments);
      }
      box.current?.focus();
      return;
    }
    if (councilOpen && override === undefined) {
      if (continuousCouncil && sessionId !== null) await saveCouncilRoster();
      else await sendCouncil(text);
      return;
    }
    if (decision.kind === LineKind.Run) {
      if (!keepDraft && chips.length > 0) {
        notifyInfo("Remove attachments before running a command. Your draft and files have been kept.");
        return;
      }
      const before = readBox(boxId).draft;
      dispatch({ type: PendingEventType.BeginCommand });
      let end: RunEnd = RunEnd.CommandFailed;
      try {
        end = await runner.run(decision.line);
      } finally {
        if (activeBox.current === boxId) dispatch({ type: end === RunEnd.Done ? PendingEventType.Answered : PendingEventType.Failed });
      }
      if (end === RunEnd.Done) {
        if (!keepDraft && readBox(boxId).draft === before) {
          setDraft("");
        }
        return;
      }
      return;
    }
    if (continuousCouncil && sessionId === null) {
      council.open();
      return;
    }
    if (continuousCouncil && (chips.length > 0 || text.length > COUNCIL_QUESTION_LIMIT)) {
      notifyInfo(chips.length > 0 ? "Remove uploads before sending to Council. You can share workspace files with @ references."
        : `Council questions can be up to ${COUNCIL_QUESTION_LIMIT} characters.`);
      return;
    }
    dispatch({ type: PendingEventType.Begin, running });
    try {
      folderPaths.suggest(text);
      const references = messageReferences(text);
      await sendBox(boxId, text, chips.map((chip) => chip.file), onSend, references.length === 0 ? undefined : references, running && delivery === SendDelivery.Steer ? SendDelivery.Steer : undefined);
      if (activeBox.current === boxId) dispatch({ type: PendingEventType.Answered });
    } catch {
      const failed = boxSendStore(boxId).current;
      if (failed.kind === SendKind.Failed && failed.step === SendStep.Attach) {
        const current = readBox(boxId);
        const file = current.files.find((one) => fileKey(one) === failed.fileKey);
        const text = file === undefined ? undefined : pastedTextOf(file);
        if (text !== undefined) {
          writeBox(boxId, { draft: current.draft === "" ? text : `${current.draft}\n\n${text}`, files: current.files.filter((one) => one !== file) });
          if (activeBox.current === boxId) setPasteNotice("The pasted text could not be attached and has been kept in the message instead.");
        }
      }
      if (activeBox.current === boxId) dispatch({ type: PendingEventType.Failed });
    }
  };

  const picker = usePicker({
    sessionId,
    projectId,
    box,
    anchor,
    draft,
    setDraft,
    draftFiles: hostBox.files,
    wikilinks: codemirror,
    onReuseSessionFile: reuseSessionFile,
    run: (line: string, keepDraft: boolean) => void submit(line, keepDraft),
  });
  const skillList = useSkillList(true);
  const promptList = useUserPromptList(sessionId, true);
  const pickedPaths = picker.picked;
  const skillNames = skillList.data;
  const promptNames = promptList.data;
  const known = useMemo(
    () => ({
      skills: new Set((skillNames ?? []).map((skill) => skill.name)),
      prompts: new Set((promptNames ?? []).filter((prompt) => prompt.enabled && prompt.standing === "active").map((prompt) => prompt.name)),
      paths: new Set(pickedPaths.keys()),
      folders: new Set([...pickedPaths].filter(([, folder]) => folder).map(([path]) => path)),
    }),
    [skillNames, promptNames, pickedPaths],
  );
  const catalogue = useMemo<ReferenceCatalogue>(
    () =>
      skillList.isError
        ? { status: CatalogueStatus.Failed }
        : skillNames === undefined
          ? { status: CatalogueStatus.Loading }
          : { status: CatalogueStatus.Ready, ...known },
    [skillList.isError, skillNames, known],
  );
  const editedKey = JSON.stringify(editedAttachments);
  const attachmentList = useMemo(
    () => [
      ...(JSON.parse(editedKey) as typeof editedAttachments).map((one) => ({ id: one.fileId, name: one.name, mediaType: one.mediaType })),
      ...hostBox.files.map((file) => ({ id: fileKey(file), name: file.name, mediaType: file.type })),
    ],
    [editedKey, hostBox.files],
  );

  const placeholder = readOnly ? READ_ONLY_NOTE : editing !== null ? engine.t("app.composer.editHint") : running ? engine.t("app.composer.queueHint") : engine.t("app.composer.sendHint");

  const readSelectionRange = (): SelectionRange => {
    const target = box.current;
    const text = target?.editor?.getValue() ?? readBox(boxId).draft;
    const raw = target?.editor?.getSelection() ?? { from: target?.selectionStart ?? 0, to: target?.selectionEnd ?? 0 };
    const from = Math.max(0, Math.min(raw.from, raw.to, text.length));
    const to = Math.max(from, Math.min(Math.max(raw.from, raw.to), text.length));
    return { from, to, text: text.slice(from, to) };
  };

  const replaceEditorRange = (from: number, to: number, insert: string, caret = from + insert.length): void => {
    const target = box.current;
    if (target?.editor !== undefined) {
      target.editor.replaceRange(from, to, insert, caret);
      target.focus();
      return;
    }
    const current = readBox(boxId).draft;
    const safeFrom = Math.max(0, Math.min(from, current.length));
    const safeTo = Math.max(safeFrom, Math.min(to, current.length));
    const next = current.slice(0, safeFrom) + insert + current.slice(safeTo);
    setDraft(next);
    runner.clearFeedback();
    picker.onText(next, caret);
    requestAnimationFrame(() => {
      const live = box.current;
      if (live === null) return;
      live.focus();
      live.setSelectionRange(caret, caret);
    });
  };

  const openEditorContextMenu = (event: MouseEvent<HTMLElement>): void => {
    event.preventDefault();
    sendSelectionMenu({
      type: SelectionMenuEventType.Opened,
      point: menuPoint(event, event.currentTarget.getBoundingClientRect()),
      selection: readSelectionRange(),
    });
  };

  const handleMenuUndo = (): void => {
    if (readOnly) return;
    const target = box.current;
    if (target === null) return;
    target.focus();
    if (target.editor !== undefined) {
      target.editor.undo();
      return;
    }
    document.execCommand?.("undo");
  };

  const handleMenuCopy = (selection: SelectionRange): void => {
    if (selection.text === "") return;
    void navigator.clipboard?.writeText(selection.text).catch(() => undefined);
    box.current?.focus();
  };

  const handleMenuCut = (selection: SelectionRange): void => {
    if (readOnly || selection.from >= selection.to) return;
    void navigator.clipboard?.writeText(selection.text).catch(() => undefined);
    replaceEditorRange(selection.from, selection.to, "");
  };

  const handleMenuPaste = (selection: SelectionRange): void => {
    if (readOnly) return;
    const lifetime = boxLifetime(boxId);
    void navigator.clipboard?.readText().then((pasted) => {
      if (!sameBox(boxId, lifetime) || pasted === "") {
        box.current?.focus();
        return;
      }
      replaceEditorRange(selection.from, selection.to, pasted);
      void folderPaths.suggest(pasted);
    }, () => {
      box.current?.focus();
    });
  };

  const handleMenuSelectAll = (): void => {
    const target = box.current;
    if (target === null) return;
    const length = (target.editor?.getValue() ?? readBox(boxId).draft).length;
    target.focus();
    target.setSelectionRange(0, length);
  };

  const messageTextarea = (withRef: boolean) => (
    <InputGroupTextarea
      aria-label={engine.t("app.composer.message")}
      {...(withRef ? { ref: box as RefObject<HTMLTextAreaElement | null> } : {})}
      {...(readOnly ? { "aria-disabled": true, readOnly: true } : {})}
      placeholder={placeholder}
      value={draft}
      rows={2}
      autoFocus={autoFocus}
      {...picker.boxProps}
      onChange={(event) => {
        runner.clearFeedback();
        picker.onChange(event);
      }}
      onSelect={(event) => picker.onCaret(event.currentTarget.value, event.currentTarget.selectionStart)}
      onBlur={() => {
        stopTyping();
        picker.onBlur();
      }}
      onCompositionStart={() => { composing.current = true; }}
      onCompositionEnd={() => { composing.current = false; }}
      onContextMenu={openEditorContextMenu}
      onPaste={handlePaste}
      onKeyDown={(event) => {
        if (onBoxKey(event)) return;
        if (event.key === "Enter" && !event.shiftKey && !event.nativeEvent.isComposing && event.keyCode !== 229) {
          event.preventDefault();
          void submit();
        }
      }}
    />
  );

  const onBoxKey = (event: KeyboardEvent<HTMLElement>): boolean => {
    if (picker.onKeyDown(event)) {
      return true;
    }
    const steerKey = event.key === "Enter" && (event.ctrlKey || event.metaKey) && !event.shiftKey && !event.altKey;
    if (steerKey && (editing !== null || running) && !readOnly && !composing.current && !event.nativeEvent.isComposing && event.keyCode !== 229) {
      event.preventDefault();
      void submit(undefined, false, SendDelivery.Steer);
      return true;
    }
    if (event.key === "Escape" && editing !== null) {
      event.preventDefault();
      void cancelEdit();
      return true;
    }
    if (event.key === "Escape" && councilOpen && pending === null) {
      event.preventDefault();
      council.reset();
      return true;
    }
    return false;
  };

  const handlePaste = (event: ClipboardEvent<HTMLElement>): void => {
    if (readOnly || !event.clipboardData) return;
    const decision = classifyPaste(snapshotPaste(event.clipboardData), readBox(boxId).files.map((file) => file.name), composing.current || editing !== null);
    if (decision.kind === PasteDecisionKind.Attachments) {
      event.preventDefault();
      event.stopPropagation();
    }
    if (decision.files.length > 0) add(decision.files);
    if (decision.notice !== null) setPasteNotice(decision.notice);
    void folderPaths.suggest(event.clipboardData.getData("text/plain"));
  };

  const [menu, sendMenu] = useReducer(reduceMenu, MENU_IDLE);
  const askKey = ask === null ? null : ask.askId;
  useEffect(() => {
    if (ask === null) {
      sendMenu({ type: MenuEventType.AskResolved });
    } else {
      sendMenu({ type: MenuEventType.AskRaised, ask });
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [askKey]);
  useEffect(() => {
    sendMenu({ type: picker.open ? MenuEventType.PickerOpened : MenuEventType.PickerClosed });
  }, [picker.open]);

  const chooseFromMenu = (row: PickerRow): void => {
    dispatchPlus({ type: PlusEventType.Closed });
    if (row.kind === RowKind.Skill || row.kind === RowKind.Prompt) {
      const caret = box.current?.selectionStart ?? draft.length;
      const token = codemirror
        ? `${row.kind === RowKind.Skill ? skillLinkToken(row.name) : promptLinkToken(row.name)} `
        : `${row.kind === RowKind.Skill ? "$" : "!"}${row.name} `;
      const next = insertToken(draft, caret, caret, token);
      setDraft(next.text);
      box.current?.focus();
      return;
    }
    const choice = choiceOf(PickerTrigger.Commands, row, row.confirm ? PickerKey.Insert : PickerKey.Choose, sessionId !== null || row.name === COUNCIL_ID);
    if (choice.kind === ChoiceKind.Run) {
      void submit(choice.text);
    } else {
      setDraft(commandInDraft(draft, row.name).text);
      box.current?.focus();
    }
  };

  const councilMode = councilOpen && editing === null;
  const panel = councilMode ? {
    label: "Council",
    content: <CouncilComposerControls council={council} disabled={readOnly || pending !== null} {...(continuousCouncil && sessionId !== null ? { onSave: () => void saveCouncilRoster() } : {})} />,
  } : undefined;

  return (
    <form
      onSubmit={(event) => {
        event.preventDefault();
        void submit();
      }}
    >
      <ComposerContextMenu key={sessionId ?? `draft:${projectId ?? ""}`} menu={menu} ask={ask} {...(onAnswer === undefined ? {} : { onAnswer })} onFolderChosen={async (path) => folderPaths.suggest(`"${path}"`)} picker={picker.popover}
        anchor={anchor} readOnly={readOnly} {...(panel === undefined ? {} : { panel })}
        queue={queue.total === 0 || !queueExpanded ? null : <QueueMenu queue={queue} running={running} onEdit={(requestId) => void startEdit(requestId)} />}
        notices={<>
        {readOnly ? (
          <p role="note" data-slot="composer-read-only" className="px-2 py-1 text-xs text-muted-foreground">
            {READ_ONLY_NOTE}
          </p>
        ) : null}
        {alert === null ? null : (
          <ProblemAlert message={alert.message} title={alert.title} />
        )}
        {pasteNotice === null ? null : <p role="status" className="px-2 py-1 text-xs text-muted-foreground">{pasteNotice}</p>}
        <FolderPathNotices paths={folderPaths} />
        {blocked === undefined ? null : <ProblemAlert message={`${blocked} Remove it or change the model before sending. Other session limits are validated on Send.`} />}
        {editing === null ? null : (
          <p role="status" data-slot="editing-banner" className="px-2 py-1 text-xs text-muted-foreground">{engine.t("app.composer.editingQueued")}</p>
        )}
        {runner.feedback.kind === FeedbackKind.Usage ? (
          <p role="status" data-slot="command-usage" className="px-2 py-1 text-xs text-muted-foreground">
            {runner.feedback.text}
          </p>
        ) : null}
        </>}
        ctx={{ ...(sessionId === null ? {} : { sessionId }), sessionType, route: "chat" }} />
      <InputGroup
        ref={setAnchor}
        data-dragging={dragging || undefined}
        className="h-auto rounded-(--composer-radius) data-[dragging]:ring-3 data-[dragging]:ring-ring/50"
        onDragOver={(event) => {
          event.preventDefault();
          setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={(event) => {
          event.preventDefault();
          setDragging(false);
          add(Array.from(event.dataTransfer.files));
        }}
      >
        <InterimPill text={dictation.view.interim} />
        {editedAttachments.length === 0 ? null : (
          <InputGroupAddon align="block-start">
            <div role="group" aria-label={engine.t("app.composer.queuedAttachments")} className="flex flex-wrap items-end gap-2 pt-2.5">
              {editedAttachments.map((attachment, at) => <MessageAttachmentCard key={`${attachment.fileId}:${at}`} attachment={attachment} presentation="row" />)}
            </div>
          </InputGroupAddon>
        )}
        {chips.length === 0 ? null : (
          <InputGroupAddon align="block-start">
            <AttachmentGroup aria-label={engine.t("app.composer.files")} className="items-center pr-2 pt-2.5">
              {previewEntries(chips).map(({ item: chip, index, shape }) => shape === PreviewShape.Thumbnail && imageUrls.has(chip.id) ? (
                <AttachmentThumbnail key={chip.id} name={chip.file.name} url={imageUrls.get(chip.id)!} index={index} onRemove={() => removeChip(chip.id)} />
              ) : (
                <Attachment key={chip.id} size="sm" data-file={chip.file.name}>
                  <AttachmentMedia>
                    <FileKindIcon path={chip.file.name} />
                  </AttachmentMedia>
                  <AttachmentContent>
                    <AttachmentTitle>{chip.file.name}</AttachmentTitle>
                    <AttachmentDescription>{pastedTextOf(chip.file) === undefined ? display.formatBytes(chip.file.size) : engine.t("app.composer.pastedTextSize", { size: display.formatBytes(chip.file.size) })}</AttachmentDescription>
                  </AttachmentContent>
                  <AttachmentActions>
                    {pastedTextOf(chip.file) === undefined ? null : <AttachmentAction aria-label={engine.t("app.composer.inspectFile", { name: chip.file.name })} onClick={() => setPreview({ kind: PreviewKind.Text, file: chip.file })}><FileIcon /></AttachmentAction>}
                    <AttachmentAction aria-label={engine.t("app.composer.removeFile", { name: chip.file.name })} onClick={() => removeChip(chip.id)}>
                      <XIcon />
                    </AttachmentAction>
                  </AttachmentActions>
                </Attachment>
              ))}
            </AttachmentGroup>
          </InputGroupAddon>
        )}
        {codemirror ? (
          <Suspense fallback={messageTextarea(false)}>
            <ComposerCodeMirror
              value={draft}
              onText={onEditorText}
              onCaret={picker.onCaret}
              onSubmit={() => void submit()}
              placeholder={placeholder}
              readOnly={readOnly}
              label={engine.t("app.composer.message")}
              autoFocus={!!autoFocus}
              attachments={attachmentList.length}
              attachmentList={attachmentList}
              references={catalogue}
              aria={picker.boxProps}
              handleRef={box}
              onKeyDownCapture={(event) => { if (onBoxKey(event)) event.stopPropagation(); }}
              onPasteCapture={handlePaste}
              onDropCapture={(event) => {
                if (event.dataTransfer.files.length === 0) return;
                event.preventDefault();
                event.stopPropagation();
                setDragging(false);
                add(Array.from(event.dataTransfer.files));
              }}
              onContextMenu={openEditorContextMenu}
              onBlur={picker.onBlur}
              onCompositionStart={() => { composing.current = true; }}
              onCompositionEnd={() => { composing.current = false; }}
            />
          </Suspense>
        ) : (
        messageTextarea(true)
        )}
        <TooltipGroup>
        <InputGroupAddon align="block-end" className={FOOTER_ROW}>
          <div className={FOOTER_START}>
            <ComposerMenu sessionId={sessionId} plus={plus} onPlus={dispatchPlus} onChoose={chooseFromMenu} onAttachFiles={() => void pick()} onAddFolder={() => openModal(ComposerModalKind.Folders, true)} {...(onViewAttachments === undefined ? {} : { onViewAttachments })} />
            <PermissionSelector sessionId={sessionId} />
            {sessionId === null && council.available && onSessionTypeChange !== undefined ? (
              <div role="group" aria-label={engine.t("app.composer.sessionType")} className="flex items-center gap-0.5">
                <InputGroupButton
                  type="button"
                  size="xs"
                  variant={!continuousCouncil ? "secondary" : "ghost"}
                  aria-pressed={!continuousCouncil}
                  disabled={readOnly || pending !== null}
                  onClick={() => {
                    if (continuousCouncil) council.reset();
                    onSessionTypeChange(null);
                  }}
                >
                  {engine.t("app.composer.sessionChat")}
                </InputGroupButton>
                <InputGroupButton
                  type="button"
                  size="xs"
                  variant={continuousCouncil ? "secondary" : "ghost"}
                  aria-pressed={continuousCouncil}
                  disabled={readOnly || pending !== null}
                  onClick={() => onSessionTypeChange(COUNCIL_SESSION_TYPE)}
                >
                  {engine.t("app.composer.sessionCouncil")}
                </InputGroupButton>
              </div>
            ) : null}
          </div>
          <div className={FOOTER_END}>
            {queue.total > 0 && (
              <InputGroupButton type="button" aria-haspopup="dialog" aria-expanded={queueExpanded} onClick={() => setQueueExpanded(open => !open)}>
                {engine.t("app.composer.queueCount", { count: queue.total })}
              </InputGroupButton>
            )}
            {sessionId === null ? null : <ContextMeter sessionId={sessionId} timelineId={timelineId} window={contextWindow} route={contextRoute} open={popup.kind === PopupKind.Meter} onOpenChange={meterOpen} />}
            {continuousCouncil ? <InputGroupButton type="button" aria-expanded={councilOpen} disabled={!council.available || pending !== null} onClick={() => { if (councilOpen) council.reset(); else council.open(); }}>{engine.t("app.composer.councilMembers")}</InputGroupButton>
              : <ModelSelector sessionId={sessionId} labels={labels} {...(draftModel === undefined ? {} : { draft: draftModel })} {...(draftHarness === undefined ? {} : { draftHarness })} />}
            <DictationButton dictation={dictation} />
            {controls.cancelEdit === "hidden" ? null : (
              <Tip label={engine.t("app.composer.cancelEditTip")}>
                <InputGroupButton type="button" variant="secondary" size="icon-sm" aria-label={engine.t("app.composer.cancelEdit")} className="rounded-(--composer-action-radius)" disabled={controls.cancelEdit === "disabled"} onClick={() => void cancelEdit()}>
                  <XIcon />
                </InputGroupButton>
              </Tip>
            )}
            {controls.save === "hidden" ? null : (
              <Tip label={engine.t("app.composer.saveEditTip")}>
                <InputGroupButton type="submit" variant="default" size="icon-sm" aria-label={engine.t("app.composer.saveEdit")} className="rounded-(--composer-action-radius)" disabled={controls.save === "disabled"}>
                  <ArrowUpIcon />
                </InputGroupButton>
              </Tip>
            )}
            {councilMode || controls.queue === "hidden" ? null : (
              <Tip label={engine.t("app.composer.queueTip")}>
                <InputGroupButton type="submit" variant="secondary" size="icon-sm" aria-label={engine.t("app.composer.queue")} className="rounded-(--composer-action-radius)" disabled={controls.queue === "disabled"}>
                  <ArrowUpRightIcon />
                </InputGroupButton>
              </Tip>
            )}
            {controls.stop && onStop !== undefined ? <ComposerStop onStop={onStop} /> : null}
            {pending !== PendingKind.Send && pending !== PendingKind.Queue ? null : <InputGroupButton type="button" aria-label={engine.t("app.composer.cancelSend")} onClick={() => boxSendStore(boxId).abort?.abort()}>{engine.t("app.composer.cancelSend")}</InputGroupButton>}
            {councilMode && continuousCouncil && sessionId !== null ? null : councilMode ? (
              <Tip label={engine.t("app.composer.sendToCouncil")}>
                <InputGroupButton type="submit" variant="default" size="icon-sm" aria-label={engine.t("app.composer.sendToCouncil")} className="rounded-(--composer-action-radius)" disabled={readOnly || pending !== null || !council.ready || draft.trim() === ""}>
                  <ArrowUpIcon />
                </InputGroupButton>
              </Tip>
            ) : controls.send === "hidden" ? null : (
              <Tip label={engine.t("app.composer.sendTip")}>
                <InputGroupButton type="submit" variant="default" size="icon-sm" aria-label={engine.t("app.composer.send")} className="rounded-(--composer-action-radius)" disabled={controls.send === "disabled"}>
                  <ArrowUpIcon />
                </InputGroupButton>
              </Tip>
            )}
          </div>
        </InputGroupAddon>
        </TooltipGroup>
      </InputGroup>
      <ComposerStatusRow sessionId={sessionId} running={running} onOpenFolders={() => openModal(ComposerModalKind.Folders)} />
      {runner.confirm.kind === ConfirmKind.Asking ? (
        <WhilePaneVisible>
          <Suspense fallback={null}>
            <RunConfirm sessionId={sessionId} line={runner.confirm.line} onAnswer={runner.confirm.answer} />
          </Suspense>
        </WhilePaneVisible>
      ) : null}
      {popup.kind !== PopupKind.Modal ? null : (
        <ComposerModal kind={popup.modal} sessionId={sessionId} {...(popup.adding === undefined ? {} : { adding: popup.adding })} onClose={() => sendPopup({ type: PopupEventType.Close, kind: PopupKind.Modal })} />
      )}
      {popup.kind !== PopupKind.Help ? null : (
        <Suspense fallback={null}>
          <HelpDialog sessionId={sessionId} search={popup.search} onClose={() => sendPopup({ type: PopupEventType.Close, kind: PopupKind.Help })} />
        </Suspense>
      )}
      <ComposerSelectionMenu
        state={selectionMenu}
        dispatch={sendSelectionMenu}
        draft={draft}
        readOnly={readOnly}
        takenSkills={(skillNames ?? []).filter((skill) => !skill.editable).map((skill) => skill.name)}
        onUndo={handleMenuUndo}
        onCut={handleMenuCut}
        onCopy={handleMenuCopy}
        onPaste={handleMenuPaste}
        onSelectAll={handleMenuSelectAll}
      />
      {preview === null || !hostBox.files.includes(preview) ? null : <PastedTextPreview name={preview.name} text={pastedTextOf(preview) ?? ""} onClose={() => setPreview({ kind: PreviewKind.Closed })} onMove={() => {
        const target = box.current;
        const text = pastedTextOf(preview);
        if (target === null || text === undefined || readOnly) return;
        const current = readBox(boxId);
        if (!current.files.includes(preview)) return;
        const start = target.selectionStart;
        const end = target.selectionEnd;
        writeBox(boxId, { draft: current.draft.slice(0, start) + text + current.draft.slice(end), files: current.files.filter((file) => file !== preview) });
        setPreview({ kind: PreviewKind.Closed });
        requestAnimationFrame(() => { target.focus(); target.setSelectionRange(start + text.length, start + text.length); });
      }} />}
    </form>
  );
}
