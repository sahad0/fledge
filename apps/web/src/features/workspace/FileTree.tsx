import { useMemo, useState } from "react";
import type { FileTreeNode } from "@fledge/core";
import { ChevronDown, ChevronRight } from "lucide-react";

import { cx } from "../../lib/cx.ts";
import { deletedPaths, dirsWithChanges, visibleRows, type FileMark } from "../../lib/tree.ts";
import { AuthorDot } from "./AuthorMark.tsx";

const WHO = { agent: "changed by an agent", human: "changed by you" } as const;

function Marks({ mark }: { mark: FileMark | undefined }) {
  if (mark === undefined) return null;
  const label = mark.actors.length === 0 ? `${mark.status}, not on record` : `${mark.status}, ${mark.actors.map((actor) => WHO[actor]).join(" and ")}`;
  return (
    <span className="flex shrink-0 gap-1" role="img" aria-label={label} title={label}>
      {mark.actors.length === 0 ? <AuthorDot actor="system" /> : mark.actors.map((actor) => <AuthorDot key={actor} actor={actor} />)}
    </span>
  );
}

/**
 * Workspace files with authorship dots. Top-level folders and folders holding changes start open;
 * clicking a folder flips it.
 */
export function FileTree({
  root,
  marks,
  activePath,
  onOpen,
}: {
  root: FileTreeNode;
  marks: ReadonlyMap<string, FileMark>;
  activePath: string | null;
  onOpen: (path: string) => void;
}) {
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(new Set());
  const changedDirs = useMemo(() => dirsWithChanges(marks.keys()), [marks]);
  const isOpen = (path: string) => {
    const byDefault = !path.includes("/") || changedDirs.has(path);
    return flipped.has(path) ? !byDefault : byDefault;
  };
  const rows = visibleRows(root, isOpen);
  const deleted = deletedPaths(marks);

  const flip = (path: string) =>
    setFlipped((current) => {
      const next = new Set(current);
      if (!next.delete(path)) next.add(path);
      return next;
    });

  if (rows.length === 0 && deleted.length === 0) {
    return <p className="m-0 px-4 py-1 text-fg-2">This workspace has no files yet.</p>;
  }

  const row = "flex h-6 w-full items-center gap-1 pr-3 text-left whitespace-nowrap outline-offset-[-1px]";
  return (
    <ul className="m-0 list-none p-0 pb-2" aria-label="Workspace files">
      {rows.map(({ node, depth }) => {
        const indent = { paddingLeft: `${12 + depth * 12}px` };
        if (node.type === "dir") {
          const open = isOpen(node.path);
          const Chevron = open ? ChevronDown : ChevronRight;
          return (
            <li key={node.path}>
              <button type="button" aria-expanded={open} onClick={() => flip(node.path)} style={indent} className={cx(row, "text-fg-2 hover:bg-raised")}>
                <Chevron size={12} strokeWidth={1.5} className="shrink-0 text-fg-3" aria-hidden="true" />
                <span className="truncate">{node.name}</span>
              </button>
            </li>
          );
        }
        const active = node.path === activePath;
        return (
          <li key={node.path}>
            <button
              type="button"
              onClick={() => onOpen(node.path)}
              aria-current={active ? "true" : undefined}
              style={{ paddingLeft: `${12 + depth * 12 + 16}px` }}
              className={cx(row, "gap-2", active ? "bg-sel text-fg" : "text-fg hover:bg-raised")}
            >
              <span className="min-w-0 flex-1 truncate">{node.name}</span>
              <Marks mark={marks.get(node.path)} />
            </button>
          </li>
        );
      })}
      {deleted.map((path) => (
        <li key={path} className="flex h-6 items-center gap-2 pr-3 pl-7 text-fg-3 line-through" title={`${path} was deleted`}>
          <span className="min-w-0 flex-1 truncate">{path}</span>
          <Marks mark={marks.get(path)} />
        </li>
      ))}
    </ul>
  );
}
