// The message box of the composer as a CodeMirror editor (the `composerCodemirror` flag). The composer loads this module on demand (`lazy`), so CodeMirror is not
// in the chat's own code while the textarea is the box. It adds nothing to what the composer does: the same text, caret, keys, paste and drop, through the editor core.
import { useMemo } from "react";
import type { ClipboardEvent, DragEvent, FocusEventHandler, KeyboardEvent, MutableRefObject, ReactEventHandler } from "react";

import { EditorCore } from "../editor/EditorCore";
import type { ComposerBoxHandle } from "../editor/Controller";
import { composerProfile } from "../editor/Profiles";
import { attachmentCount, referenceCatalogue } from "../editor/Pills";
import type { ReferenceCatalogue } from "../editor/ReferenceTokens";

export type ComposerCodeMirrorProps = {
  readonly value: string;
  /** The person changed the text. */
  readonly onText: (text: string, caret: number) => void;
  /** The caret moved without a change of the text. */
  readonly onCaret: (text: string, caret: number) => void;
  readonly onSubmit: () => void;
  readonly placeholder: string;
  readonly readOnly: boolean;
  /** The accessible name, the same as the textarea's. */
  readonly label: string;
  readonly autoFocus: boolean;
  /** The number of attachments in the row: the pills of tokens up to it are drawn. */
  readonly attachments: number;
  /** The combobox attributes a picker puts on the box while it is open. */
  /** What the `$skill` and `@path` tokens are checked against; none: no reference pill is drawn. */
  readonly references?: ReferenceCatalogue;
  readonly aria: Readonly<Record<string, string | boolean | undefined>>;
  readonly handleRef: MutableRefObject<ComposerBoxHandle | null>;
  /** The composer's own handlers, seen before the editor sees the event (React's capture phase), so a picker key, a paste of files or a drop is the composer's first. */
  readonly onKeyDownCapture: (event: KeyboardEvent<HTMLElement>) => void;
  readonly onPasteCapture: (event: ClipboardEvent<HTMLElement>) => void;
  readonly onDropCapture: (event: DragEvent<HTMLElement>) => void;
  readonly onBlur: FocusEventHandler<HTMLElement>;
  readonly onCompositionStart: ReactEventHandler<HTMLElement>;
  readonly onCompositionEnd: ReactEventHandler<HTMLElement>;
};

export default function ComposerCodeMirror({ value, onText, onCaret, onSubmit, placeholder, readOnly, label, autoFocus, attachments, references, aria, handleRef, onKeyDownCapture, onPasteCapture, onDropCapture, onBlur, onCompositionStart, onCompositionEnd }: ComposerCodeMirrorProps) {
  const profile = useMemo(() => composerProfile({ placeholder, readOnly }), [placeholder, readOnly]);
  const extras = useMemo(() => [attachmentCount.of(attachments), ...(references === undefined ? [] : [referenceCatalogue.of(references)])], [attachments, references]);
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
      onBlur={onBlur}
      onCompositionStart={onCompositionStart}
      onCompositionEnd={onCompositionEnd}
    >
      <EditorCore value={value} onChange={onText} onCaret={onCaret} profile={profile} commands={commands} extras={extras} attributes={attributes} autoFocus={autoFocus} handleRef={handleRef} />
    </div>
  );
}
