import { useMemo } from "react";
import type { ClipboardEvent, DragEvent, FocusEventHandler, KeyboardEvent, MutableRefObject, ReactEventHandler } from "react";

import { EditorCore } from "../editor/EditorCore";
import type { ComposerBoxHandle } from "../editor/Controller";
import { composerProfile } from "../editor/Profiles";
import { attachmentCount, attachmentItems, referenceCatalogue } from "../editor/Pills";
import type { AttachmentPillItem } from "../editor/Pills";
import type { ReferenceCatalogue } from "../editor/ReferenceTokens";

export type ComposerCodeMirrorProps = {
  readonly value: string;
  readonly onText: (text: string, caret: number) => void;
  readonly onCaret: (text: string, caret: number) => void;
  readonly onSubmit: () => void;
  readonly placeholder: string;
  readonly readOnly: boolean;
  readonly label: string;
  readonly autoFocus: boolean;
  readonly attachments: number;
  readonly attachmentList?: readonly AttachmentPillItem[];
  readonly references?: ReferenceCatalogue;
  readonly aria: Readonly<Record<string, string | boolean | undefined>>;
  readonly handleRef: MutableRefObject<ComposerBoxHandle | null>;
  readonly onKeyDownCapture: (event: KeyboardEvent<HTMLElement>) => void;
  readonly onPasteCapture: (event: ClipboardEvent<HTMLElement>) => void;
  readonly onDropCapture: (event: DragEvent<HTMLElement>) => void;
  readonly onContextMenu?: ReactEventHandler<HTMLElement>;
  readonly onBlur: FocusEventHandler<HTMLElement>;
  readonly onCompositionStart: ReactEventHandler<HTMLElement>;
  readonly onCompositionEnd: ReactEventHandler<HTMLElement>;
};

export default function ComposerCodeMirror({ value, onText, onCaret, onSubmit, placeholder, readOnly, label, autoFocus, attachments, attachmentList, references, aria, handleRef, onKeyDownCapture, onPasteCapture, onDropCapture, onContextMenu, onBlur, onCompositionStart, onCompositionEnd }: ComposerCodeMirrorProps) {
  const profile = useMemo(() => composerProfile({ placeholder, readOnly }), [placeholder, readOnly]);
  const extras = useMemo(
    () => [
      attachmentCount.of(attachments),
      ...(attachmentList === undefined ? [] : [attachmentItems.of(attachmentList)]),
      ...(references === undefined ? [] : [referenceCatalogue.of(references)]),
    ],
    [attachments, attachmentList, references],
  );
  const commands = useMemo(() => ({ onSubmit }), [onSubmit]);
  const attributes = {
    "aria-label": label,
    "data-slot": "input-group-control",
    ...(readOnly ? { "aria-disabled": "true", "aria-readonly": "true" } : {}),
    ...Object.fromEntries(Object.entries(aria).filter((entry): entry is [string, string | true] => entry[1] !== undefined && entry[1] !== false).map(([name, one]) => [name, String(one)])),
  };
  return (
    <div
      data-slot="composer-editor"
      className="w-full min-w-0 flex-1 text-base md:text-sm"
      onKeyDownCapture={onKeyDownCapture}
      onPasteCapture={onPasteCapture}
      onDropCapture={onDropCapture}
      onContextMenuCapture={onContextMenu}
      onBlur={onBlur}
      onCompositionStart={onCompositionStart}
      onCompositionEnd={onCompositionEnd}
    >
      <EditorCore value={value} onChange={onText} onCaret={onCaret} profile={profile} commands={commands} extras={extras} attributes={attributes} autoFocus={autoFocus} handleRef={handleRef} />
    </div>
  );
}
