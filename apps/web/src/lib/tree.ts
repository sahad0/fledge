import type { ChangeActor, ChangeStatus, FileChange, FileTreeNode } from "@fledge/core";

export interface FileMark {
  readonly status: ChangeStatus;
  /** Who the log says changed the file, agent first; empty when nobody is on record yet. */
  readonly actors: ReadonlyArray<ChangeActor>;
}

export function changeMarks(files: ReadonlyArray<FileChange>): Map<string, FileMark> {
  const marks = new Map<string, FileMark>();
  for (const file of files) {
    const actors = (["agent", "human"] as const).filter((actor) => file.changedBy.includes(actor));
    marks.set(file.path, { status: file.status, actors });
  }
  return marks;
}

/** Every directory that holds a changed file somewhere below it. */
export function dirsWithChanges(paths: Iterable<string>): Set<string> {
  const dirs = new Set<string>();
  for (const path of paths) {
    const parts = path.split("/");
    for (let index = 1; index < parts.length; index += 1) dirs.add(parts.slice(0, index).join("/"));
  }
  return dirs;
}

export interface TreeRow {
  readonly node: FileTreeNode;
  readonly depth: number;
}

/** Visible rows of the tree, depth first, skipping the children of collapsed directories. */
export function visibleRows(root: FileTreeNode, isOpen: (path: string) => boolean): TreeRow[] {
  const rows: TreeRow[] = [];
  const walk = (nodes: ReadonlyArray<FileTreeNode>, depth: number) => {
    for (const node of nodes) {
      rows.push({ node, depth });
      if (node.type === "dir" && isOpen(node.path)) walk(node.children ?? [], depth + 1);
    }
  };
  walk(root.children ?? [], 0);
  return rows;
}

/** Deleted files are gone from the tree; list them so the candidate still sees them. */
export function deletedPaths(marks: ReadonlyMap<string, FileMark>): string[] {
  return [...marks].filter(([, mark]) => mark.status === "deleted").map(([path]) => path).sort();
}

export function languageOf(path: string): "javascript" | "typescript" | "jsx" | "tsx" | "python" | null {
  const ext = path.slice(path.lastIndexOf(".") + 1).toLowerCase();
  switch (ext) {
    case "js":
    case "mjs":
    case "cjs":
      return "javascript";
    case "jsx":
      return "jsx";
    case "ts":
    case "mts":
    case "cts":
      return "typescript";
    case "tsx":
      return "tsx";
    case "py":
      return "python";
    default:
      return null;
  }
}
