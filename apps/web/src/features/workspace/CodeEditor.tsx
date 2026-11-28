import { useEffect, useMemo, useRef } from "react";
import { javascript } from "@codemirror/lang-javascript";
import { python } from "@codemirror/lang-python";
import { HighlightStyle, syntaxHighlighting } from "@codemirror/language";
import { tags } from "@lezer/highlight";
import CodeMirror, {
  EditorView,
  GutterMarker,
  RangeSet,
  StateEffect,
  StateField,
  gutter,
  type Extension,
  type ReactCodeMirrorRef,
} from "@uiw/react-codemirror";

import { languageOf } from "../../lib/tree.ts";

export type Author = "agent" | "human";

const theme = EditorView.theme(
  {
    "&": { backgroundColor: "var(--bg-0)", color: "#d4d3cf", height: "100%" },
    ".cm-content": { padding: "8px 0", caretColor: "var(--text)" },
    ".cm-cursor, .cm-dropCursor": { borderLeftColor: "var(--text)", borderLeftWidth: "2px" },
    ".cm-gutters": { backgroundColor: "var(--bg-0)", border: "none", color: "var(--text-3)" },
    ".cm-lineNumbers .cm-gutterElement": { padding: "0 12px 0 16px", minWidth: "44px", fontVariantNumeric: "tabular-nums" },
    ".cm-activeLine": { backgroundColor: "var(--bg-1)" },
    ".cm-activeLineGutter": { backgroundColor: "var(--bg-1)", color: "var(--text)" },
    "&.cm-focused .cm-selectionBackground, .cm-selectionBackground, .cm-content ::selection": { backgroundColor: "#3d3a52 !important" },
    ".cm-matchingBracket": { backgroundColor: "var(--bg-3)", outline: "none" },
    ".fl-author": { width: "2px", height: "100%" },
    ".fl-author-gutter .cm-gutterElement": { padding: "0 10px 0 0" },
    ".fl-author-agent": { backgroundColor: "var(--agent)" },
    ".fl-author-human": { backgroundColor: "var(--human)" },
  },
  { dark: true },
);

// Restrained syntax colours: warm keywords and numbers, sage strings, quiet comments.
const highlight = syntaxHighlighting(
  HighlightStyle.define([
    { tag: [tags.keyword, tags.controlKeyword, tags.definitionKeyword, tags.moduleKeyword, tags.operatorKeyword, tags.bool, tags.null, tags.self], color: "var(--code-keyword)" },
    { tag: [tags.number, tags.meta], color: "var(--code-keyword)" },
    { tag: [tags.string, tags.special(tags.string), tags.regexp], color: "var(--code-string)" },
    { tag: [tags.comment, tags.lineComment, tags.blockComment], color: "var(--text-3)" },
    { tag: [tags.function(tags.definition(tags.variableName)), tags.definition(tags.className)], color: "var(--text)", fontWeight: "500" },
  ]),
);

class AuthorMarker extends GutterMarker {
  constructor(readonly author: Author) {
    super();
  }
  override eq(other: GutterMarker) {
    return other instanceof AuthorMarker && other.author === this.author;
  }
  override toDOM() {
    const bar = document.createElement("div");
    bar.className = `fl-author fl-author-${this.author}`;
    return bar;
  }
}

const MARKERS = { agent: new AuthorMarker("agent"), human: new AuthorMarker("human") };
const setMarks = StateEffect.define<{ lines: ReadonlyArray<number>; author: Author }>();

/** Changed-line marks that follow edits in the buffer until the next diff replaces them. */
const marksField = StateField.define<RangeSet<GutterMarker>>({
  create: () => RangeSet.empty,
  update(marks, transaction) {
    let next = marks.map(transaction.changes);
    for (const effect of transaction.effects) {
      if (!effect.is(setMarks)) continue;
      const doc = transaction.state.doc;
      const ranges = effect.value.lines
        .filter((line) => line >= 1 && line <= doc.lines)
        .map((line) => MARKERS[effect.value.author].range(doc.line(line).from));
      next = RangeSet.of(ranges, true);
    }
    return next;
  },
});

const authorGutter = gutter({ class: "fl-author-gutter", markers: (view) => view.state.field(marksField) });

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

/**
 * The file editor. `changedLines` (1-based, in the saved file) get a 2px bar in the gutter in the
 * colour of `author`.
 */
export function CodeEditor({
  path,
  value,
  onChange,
  labelledBy,
  changedLines,
  author,
}: {
  path: string;
  value: string;
  onChange: (value: string) => void;
  labelledBy: string;
  changedLines: ReadonlyArray<number>;
  author: Author | null;
}) {
  const ref = useRef<ReactCodeMirrorRef>(null);
  const extensions = useMemo(
    () => [theme, highlight, marksField, authorGutter, EditorView.contentAttributes.of({ "aria-labelledby": labelledBy }), ...languageFor(path)],
    [path, labelledBy],
  );

  const key = `${author ?? ""}:${changedLines.join(",")}`;
  // Pushes server-derived marks into CodeMirror, which owns its own state.
  useEffect(() => {
    const view = ref.current?.view;
    if (view === undefined) return;
    view.dispatch({ effects: setMarks.of({ lines: author === null ? [] : changedLines, author: author ?? "agent" }) });
    // eslint-disable-next-line react-hooks/exhaustive-deps -- `key` captures both inputs
  }, [key]);

  return (
    <CodeMirror
      ref={ref}
      value={value}
      onChange={onChange}
      extensions={extensions}
      theme="none"
      height="100%"
      className="fl-editor h-full"
      onCreateEditor={(view) =>
        view.dispatch({ effects: setMarks.of({ lines: author === null ? [] : changedLines, author: author ?? "agent" }) })
      }
      basicSetup={{ foldGutter: false, highlightActiveLine: true, autocompletion: false, syntaxHighlighting: false }}
    />
  );
}
