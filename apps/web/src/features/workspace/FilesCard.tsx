import type { FileTreeResponse } from "@fledge/core";
import { RefreshCw } from "lucide-react";

import { IconButton } from "../../components/ui/Button.tsx";
import { Card, CardHeader } from "../../components/ui/Card.tsx";
import { ErrorState, LoadingState } from "../../components/ui/States.tsx";
import type { AsyncState } from "../../hooks/useAsync.ts";
import type { FileTag } from "../../lib/tree.ts";
import { FileTree } from "./FileTree.tsx";

export function FilesCard({
  tree,
  onReload,
  tags,
  activePath,
  onOpen,
}: {
  tree: AsyncState<FileTreeResponse>;
  onReload: () => void;
  tags: ReadonlyMap<string, FileTag>;
  activePath: string | null;
  onOpen: (path: string) => void;
}) {
  return (
    <Card aria-labelledby="files-heading" className="flex-1">
      <CardHeader
        id="files-heading"
        title="Files"
        actions={<IconButton label="Refresh files" icon={<RefreshCw size={13} />} onClick={onReload} className="-mr-1.5" />}
      />
      <div className="min-h-0 flex-1 overflow-y-auto">
        {tree.data !== null ? (
          <FileTree root={tree.data.root} tags={tags} activePath={activePath} onOpen={onOpen} />
        ) : tree.status === "error" ? (
          <ErrorState error={tree.error} title="Could not list the files" onRetry={onReload} />
        ) : (
          <LoadingState label="Loading files" lines={6} />
        )}
      </div>
    </Card>
  );
}
