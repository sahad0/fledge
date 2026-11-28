import { useMemo } from "react";
import { javascript } from "@codemirror/lang-javascript";
import { python } from "@codemirror/lang-python";
import CodeMirror, { EditorView, type Extension } from "@uiw/react-codemirror";

import { languageOf } from "../../lib/tree.ts";

const baseTheme = EditorView.theme({
  "&": { backgroundColor: "var(--surface)", color: "var(--ink)" },
  ".cm-content": { padding: "10px 0" },
  ".cm-activeLine": { backgroundColor: "rgb(31 122 77 / 0.05)" },
  ".cm-activeLineGutter": { backgroundColor: "transparent", color: "var(--ink)" },
  ".cm-lineNumbers .cm-gutterElement": { padding: "0 12px 0 14px", minWidth: "44px" },
  ".cm-selectionBackground, &.cm-focused .cm-selectionBackground": { backgroundColor: "rgb(31 122 77 / 0.16) !important" },
});

function languageFor(path: string): Extension[] {
  switch (languageOf(path)) {
    case "javascript":
      return [javascript()];
    case "jsx":
      return [javascript({ jsx: true })];
    case "typescript":
      return [javascript({ typescript: true })];
    case "tsx":
      return [javascript({ typescript: true, jsx: true })];
    case "python":
      return [python()];
    case null:
      return [];
  }
}

export function CodeEditor({ path, value, onChange, labelledBy }: { path: string; value: string; onChange: (value: string) => void; labelledBy: string }) {
  const extensions = useMemo(
    () => [baseTheme, EditorView.contentAttributes.of({ "aria-labelledby": labelledBy }), ...languageFor(path)],
    [path, labelledBy],
  );
  return (
    <CodeMirror
      value={value}
      onChange={onChange}
      extensions={extensions}
      height="100%"
      className="fl-editor h-full"
      basicSetup={{ foldGutter: false, highlightActiveLine: true, autocompletion: false }}
    />
  );
}
