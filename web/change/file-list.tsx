import { Button } from "@fungi.computer/caps/components/button";
import { Checkbox } from "@fungi.computer/caps/components/checkbox";
import { DataList, DataRow } from "@fungi.computer/caps/components/data-list";
import { Status } from "@fungi.computer/caps/components/status";
import type { FileDiff } from "../../shared/contract.js";
import type { ViewedFiles } from "./use-viewed-files.js";
import "./change.css";

/** Compact file navigation; choosing a file and marking it viewed are separate actions. */
export function ChangeFileList({
  files,
  selected,
  conflicts,
  viewed,
  mark,
  select,
}: {
  files: readonly FileDiff[];
  selected: string | null;
  conflicts: readonly string[];
  viewed: ViewedFiles["viewed"];
  mark: ViewedFiles["mark"];
  select: (path: string) => void;
}) {
  return (
    <section className="change-files" aria-label="Changed files">
      <div className="change-files-summary">
        {files.length === 0
          ? "No files shown"
          : `${String(viewed.size)} of ${String(files.length)} viewed`}
      </div>
      <DataList density="compact" className="change-file-list">
        {files.map((file) => (
          <DataRow
            key={file.path}
            className="change-file-row"
            data-selected={file.path === selected || undefined}
            data-viewed={viewed.has(file.path) || undefined}
          >
            <Button
              size="sm"
              variant="ghost"
              className="change-file-open"
              aria-label={`Open diff for ${file.path}`}
              aria-current={file.path === selected ? "true" : undefined}
              onClick={() => {
                select(file.path);
              }}
            >
              <span className="change-file-path" title={file.path}>
                <bdi>{file.path}</bdi>
              </span>
            </Button>
            {conflicts.includes(file.path) ? (
              <Status size="compact" tone="error" label="Conflict" />
            ) : null}
            <span className="change-file-totals">
              <span>+{file.additions}</span>
              <span>−{file.deletions}</span>
            </span>
            <Checkbox
              appearance="compact"
              aria-label={`Viewed ${file.path}`}
              checked={viewed.has(file.path)}
              onChange={(event) => {
                mark(file.path, event.currentTarget.checked);
              }}
            />
          </DataRow>
        ))}
      </DataList>
    </section>
  );
}
