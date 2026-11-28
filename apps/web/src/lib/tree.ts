import type { FileChange, FileTreeNode } from "@fledge/core";

export type FileTag = "changed" | "new" | "deleted";

export function changeTags(files: ReadonlyArray<FileChange>): Map<string, FileTag> {
  const tags = new Map<string, FileTag>();
  for (const file of files) {
    tags.set(file.path, file.status === "added" ? "new" : file.status === "deleted" ? "deleted" : "changed");
  }
  return tags;
}

/** Every directory that holds a tagged file somewhere below it. */
export function dirsWithChanges(tags: ReadonlyMap<string, FileTag>): Set<string> {
  const dirs = new Set<string>();
  for (const path of tags.keys()) {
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
export function deletedPaths(tags: ReadonlyMap<string, FileTag>): string[] {
  return [...tags].filter(([, tag]) => tag === "deleted").map(([path]) => path).sort();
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
