import { useEffect, useRef } from "react";

import type { LanguageId } from "./Registry";
import { createViewerEditor, type ViewerEditor } from "./ViewerCodeMirror";

export type CodeViewerProps = { readonly path: string; readonly content: string; readonly language: LanguageId };

/** A read-only code view that fills its parent. One editor lives as long as the component; new content replaces the document in place. */
export default function CodeViewer({ path, content, language }: CodeViewerProps) {
  const host = useRef<HTMLDivElement>(null);
  const editor = useRef<ViewerEditor | null>(null);
  const latest = useRef({ content, language });
  latest.current = { content, language };

  useEffect(() => {
    if (!host.current) return;
    editor.current = createViewerEditor(host.current, latest.current.content, latest.current.language);
    return () => {
      editor.current?.destroy();
      editor.current = null;
    };
  }, []);

  useEffect(() => {
    editor.current?.setContent(content, language);
  }, [content, language]);

  return <div ref={host} data-testid="code-viewer" data-path={path} style={{ height: "100%", width: "100%", overflow: "hidden" }} />;
}
