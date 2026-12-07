import { useEffect, useRef } from "react";
import { DiffEditor, type DiffEditorProps } from "@monaco-editor/react";
import type { monaco } from "./monaco-setup";

/**
 * DiffEditor that disposes its two models only after the widget is gone.
 * @monaco-editor/react disposes them first on unmount, which throws "TextModel
 * got disposed before DiffEditorWidget model got reset". Models are created
 * without a path each time, so a new comparison never reuses stale text.
 */
export function SafeDiffEditor(props: DiffEditorProps) {
  const models = useRef<monaco.editor.ITextModel[]>([]);
  useEffect(
    () => () => {
      const ms = models.current;
      setTimeout(() => ms.forEach((m) => m.dispose()), 0);
    },
    [],
  );
  return (
    <DiffEditor
      {...props}
      keepCurrentOriginalModel
      keepCurrentModifiedModel
      onMount={(ed, m) => {
        const mm = ed.getModel();
        if (mm) models.current = [mm.original, mm.modified];
        props.onMount?.(ed, m);
      }}
    />
  );
}
