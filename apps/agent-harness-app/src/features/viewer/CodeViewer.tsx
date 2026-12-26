import { useEffect, useRef } from "react";
import type { FilePosition } from "../files/FilePosition";

import type { LanguageId } from "./Registry";
import { createViewerEditor, type ViewerEditor } from "./ViewerCodeMirror";

/** `editable`, `onChange`, `wrap` and `label` are for a viewer that is also an editor (the system prompt dialog); left out, the viewer is read-only as before. */
export type CodeViewerProps = {
  readonly path: string;
  readonly content: string;
  readonly language: LanguageId;
  readonly position?: FilePosition | undefined;
  readonly editable?: boolean;
  readonly wrap?: boolean;
  readonly label?: string;
  readonly onChange?: (content: string) => void;
};

export default function CodeViewer({ path, content, language, editable = false, wrap, label, onChange, position }: CodeViewerProps) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<ViewerEditor | null>(null);
  const latest = useRef({ content, language, editable, wrap, label, onChange });
  latest.current = { content, language, editable, wrap, label, onChange };

  useEffect(() => {
    if (!host.current) return;
    editor.current = createViewerEditor(host.current, latest.current.content, latest.current.language, {
      editable: latest.current.editable,
      ...(latest.current.wrap === undefined ? {} : { wrap: latest.current.wrap }),
      ...(latest.current.label === undefined ? {} : { label: latest.current.label }),
      onChange: (next) => latest.current.onChange?.(next),
    });
    return () => {
      editor.current?.destroy();
      editor.current = null;
    };
  }, []);

  useEffect(() => {
    editor.current?.setContent(content, language);
  }, [content, language]);

  useEffect(() => {
    editor.current?.setEditable(editable);
  }, [editable]);

  useEffect(() => {
    if (position !== undefined) editor.current?.jumpTo(position);
  }, [content, position]);

  return <div ref={host} data-testid="code-viewer" data-path={path} style={{ height: "100%", width: "100%", overflow: "hidden" }} />;
}
