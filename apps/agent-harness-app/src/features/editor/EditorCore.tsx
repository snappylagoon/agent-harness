import { undo } from "@codemirror/commands";
import { Annotation, Compartment, EditorSelection, EditorState, Transaction } from "@codemirror/state";
import type { Extension } from "@codemirror/state";
import { language } from "@codemirror/language";
import { EditorView } from "@codemirror/view";
import { useEffect, useMemo, useRef } from "react";
import type { CSSProperties, MutableRefObject } from "react";

import { languageLoader } from "../viewer/ViewerLanguages";
import type { ComposerBoxHandle } from "./Controller";
import { autosizeTheme, colours, keys, placeholderText, readOnlyState, showLineNumbers, undoHistory, wrapping } from "./Extensions";
import type { EditorCommands } from "./Extensions";
import { drawnPills, removeDrawnPill } from "./Pills";
import type { EditorProfile } from "./Profiles";

const External = Annotation.define<boolean>();

export type EditorCoreProps = {
  readonly value: string;
  readonly onChange: (value: string, caret: number) => void;
  readonly onCaret?: (value: string, caret: number) => void;
  readonly profile: EditorProfile;
  readonly commands?: EditorCommands;
  readonly extras?: readonly Extension[];
  readonly attributes?: Readonly<Record<string, string>>;
  readonly autoFocus?: boolean;
  readonly handleRef?: MutableRefObject<ComposerBoxHandle | null>;
  readonly className?: string;
  readonly style?: CSSProperties;
};

export function minimalChange(from: string, to: string): { readonly from: number; readonly to: number; readonly insert: string } {
  let head = 0;
  const shortest = Math.min(from.length, to.length);
  while (head < shortest && from.charCodeAt(head) === to.charCodeAt(head)) head++;
  let tail = 0;
  while (tail < shortest - head && from.charCodeAt(from.length - 1 - tail) === to.charCodeAt(to.length - 1 - tail)) tail++;
  return { from: head, to: from.length - tail, insert: to.slice(head, to.length - tail) };
}

export function profileExtensions(profile: EditorProfile, commands: EditorCommands): Extension[] {
  return [
    colours(),
    ...(profile.wrap ? [wrapping()] : []),
    ...(profile.lineNumbers ? [showLineNumbers()] : []),
    ...(profile.placeholder === null ? [] : [placeholderText(profile.placeholder)]),
    ...(profile.readOnly ? [readOnlyState()] : []),
    ...(profile.undoHistory ? [undoHistory()] : []),
    ...(profile.autosize === null ? [] : [autosizeTheme(profile.autosize)]),
    keys(profile.keymap(commands)),
    ...profile.extensions,
  ];
}

export function EditorCore({ value, onChange, onCaret, profile, commands, extras, attributes, autoFocus, handleRef, className, style }: EditorCoreProps) {
  const host = useRef<HTMLDivElement | null>(null);
  const viewRef = useRef<EditorView | null>(null);
  const latest = useRef({ onChange, onCaret, commands });
  latest.current = { onChange, onCaret, commands };
  const profileSlot = useRef(new Compartment());
  const languageSlot = useRef(new Compartment());
  const extrasSlot = useRef(new Compartment());
  const stable: EditorCommands = useMemo(
    () => ({
      onSubmit: () => latest.current.commands?.onSubmit?.(),
      onSave: () => latest.current.commands?.onSave?.(),
    }),
    [],
  );
  const bound = useMemo(() => ({ ...(commands?.onSubmit === undefined ? {} : { onSubmit: stable.onSubmit }), ...(commands?.onSave === undefined ? {} : { onSave: stable.onSave }) }), [commands?.onSubmit === undefined, commands?.onSave === undefined, stable]);
  const hostExtensions = (): Extension => [extras ?? [], EditorView.contentAttributes.of({ ...attributes })];

  useEffect(() => {
    const parent = host.current!;
    const view = new EditorView({
      parent,
      state: EditorState.create({
        doc: value,
        selection: EditorSelection.cursor(value.length),
        extensions: [
          profileSlot.current.of(profileExtensions(profile, bound)),
          languageSlot.current.of([]),
          extrasSlot.current.of(hostExtensions()),
          EditorView.updateListener.of((update) => {
            if (update.docChanged && !update.transactions.some((transaction) => transaction.annotation(External))) latest.current.onChange(update.state.doc.toString(), update.state.selection.main.head);
            else if (update.selectionSet && !update.docChanged) latest.current.onCaret?.(update.state.doc.toString(), update.state.selection.main.head);
          }),
        ],
      }),
    });
    viewRef.current = view;
    if (handleRef !== undefined) {
      handleRef.current = {
        focus: () => view.focus(),
        get selectionStart() {
          return view.state.selection.main.from;
        },
        get selectionEnd() {
          return view.state.selection.main.to;
        },
        setSelectionRange: (start, end) => {
          const length = view.state.doc.length;
          view.dispatch({ selection: EditorSelection.range(Math.min(start, length), Math.min(end, length)) });
        },
        closest: (selector) => view.dom.closest(selector),
        editor: {
          getValue: () => view.state.doc.toString(),
          getLanguage: () => view.state.facet(language)?.name ?? null,
          getSelection: () => ({ from: view.state.selection.main.from, to: view.state.selection.main.to }),
          replaceRange: (from, to, insert, caret) =>
            view.dispatch({ changes: { from, to, insert }, selection: EditorSelection.cursor(caret ?? from + insert.length), userEvent: "input", scrollIntoView: true }),
          undo: () => undo(view),
          pills: (kind) => drawnPills(view, kind),
          removePill: (range) => removeDrawnPill(view, range),
        },
      };
    }
    if (autoFocus) view.focus();
    return () => {
      if (handleRef !== undefined) handleRef.current = null;
      view.destroy();
      viewRef.current = null;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  useEffect(() => {
    const view = viewRef.current;
    if (view === null) return;
    const doc = view.state.doc.toString();
    if (doc === value) return;
    view.dispatch({ changes: minimalChange(doc, value), ...(doc === "" ? { selection: EditorSelection.cursor(value.length) } : {}), annotations: [External.of(true), Transaction.addToHistory.of(false)] });
  }, [value]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: profileSlot.current.reconfigure(profileExtensions(profile, bound)) });
  }, [profile, bound]);

  useEffect(() => {
    viewRef.current?.dispatch({ effects: extrasSlot.current.reconfigure(hostExtensions()) });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [extras, JSON.stringify(attributes ?? {})]);

  useEffect(() => {
    let current = true;
    void languageLoader(profile.language)().then(
      (support) => {
        if (current) viewRef.current?.dispatch({ effects: languageSlot.current.reconfigure(support ?? []) });
      },
      () => undefined,
    );
    return () => {
      current = false;
    };
  }, [profile.language]);

  return <div ref={host} data-slot="editor" data-profile={profile.id} className={className} style={style} />;
}

export default EditorCore;
