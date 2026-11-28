import { useMemo, useState } from "react";
import type { FileTreeNode } from "@fledge/core";
import { ChevronDown, ChevronRight } from "lucide-react";

import { Tag } from "../../components/ui/Pill.tsx";
import { cx } from "../../lib/cx.ts";
import { deletedPaths, dirsWithChanges, visibleRows, type FileTag } from "../../lib/tree.ts";

const TAG_TONE = { changed: "warn", new: "accent", deleted: "fail" } as const;

function FileTagView({ tag }: { tag: FileTag | undefined }) {
  return tag === undefined ? null : <Tag tone={TAG_TONE[tag]}>{tag}</Tag>;
}

/**
 * Workspace files with "changed" and "new" tags. Top-level folders and folders holding changes
 * start open; clicking a folder flips it.
 */
export function FileTree({
  root,
  tags,
  activePath,
  onOpen,
}: {
  root: FileTreeNode;
  tags: ReadonlyMap<string, FileTag>;
  activePath: string | null;
  onOpen: (path: string) => void;
}) {
  const [flipped, setFlipped] = useState<ReadonlySet<string>>(new Set());
  const changedDirs = useMemo(() => dirsWithChanges(tags), [tags]);
  const isOpen = (path: string) => {
    const byDefault = !path.includes("/") || changedDirs.has(path);
    return flipped.has(path) ? !byDefault : byDefault;
  };
  const rows = visibleRows(root, isOpen);
  const deleted = deletedPaths(tags);

  const flip = (path: string) =>
    setFlipped((current) => {
      const next = new Set(current);
      if (!next.delete(path)) next.add(path);
      return next;
    });

  if (rows.length === 0 && deleted.length === 0) {
    return <p className="m-0 px-3.5 py-3 text-[13px] text-muted">This workspace has no files yet.</p>;
  }

  return (
    <ul className="m-0 list-none px-1.5 py-2 font-mono text-[13px]" aria-label="Workspace files">
      {rows.map(({ node, depth }) => {
        const indent = { paddingLeft: `${8 + depth * 14}px` };
        if (node.type === "dir") {
          const open = isOpen(node.path);
          return (
            <li key={node.path}>
              <button
                type="button"
                aria-expanded={open}
                onClick={() => flip(node.path)}
                style={indent}
                className="flex w-full items-center gap-1 rounded-md py-[3px] pr-2 text-left text-muted hover:bg-paper"
              >
                {open ? <ChevronDown size={13} aria-hidden="true" /> : <ChevronRight size={13} aria-hidden="true" />}
                <span className="truncate">{node.name}/</span>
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
              style={{ paddingLeft: `${8 + depth * 14 + 17}px` }}
              className={cx(
                "flex w-full items-center justify-between gap-2 rounded-md py-[3px] pr-2 text-left",
                active ? "bg-accent-soft font-semibold text-accent-ink" : "text-ink hover:bg-paper",
              )}
            >
              <span className="truncate">{node.name}</span>
              <FileTagView tag={tags.get(node.path)} />
            </button>
          </li>
        );
      })}
      {deleted.length > 0 && (
        <>
          <li className="mt-2 px-2 pt-2 pb-1 font-sans text-[11.5px] font-semibold tracking-[0.06em] text-muted uppercase">Deleted</li>
          {deleted.map((path) => (
            <li key={path} className="flex items-center justify-between gap-2 px-2 py-[3px] text-muted line-through">
              <span className="truncate">{path}</span>
              <FileTagView tag="deleted" />
            </li>
          ))}
        </>
      )}
    </ul>
  );
}
