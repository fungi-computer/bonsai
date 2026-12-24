import { useRepositoryCommands } from "../commands.js";
import { useState } from "react";
import {
  Tabs,
  TabsList,
  TabsTrigger,
} from "@fungi.computer/caps/components/tabs";
import type { FileDiff } from "../../shared/contract.js";
import { DiffView } from "../views.js";

/** Pierre owns diff rendering; this pane owns review mode and file navigation. */
export function DiffPane({
  files,
  selected,
  select,
}: {
  files: readonly FileDiff[];
  selected: string | null;
  select: (path: string) => void;
}) {
  const [mode, setMode] = useState<"unified" | "split">("unified");
  const position = files.findIndex((file) => file.path === selected);
  const previous = files[position - 1];
  const next = files[position + 1];
  useRepositoryCommands({
    "previous-file": previous
      ? () => {
          select(previous.path);
        }
      : undefined,
    "next-file": next
      ? () => {
          select(next.path);
        }
      : undefined,
  });
  return (
    <section className="change-diff-pane" aria-label="Diff">
      <Tabs
        value={mode}
        onValueChange={(value) => {
          setMode(value === "split" ? "split" : "unified");
        }}
      >
        <TabsList aria-label="Diff layout" className="change-diff-toolbar">
          <TabsTrigger value="unified">Unified</TabsTrigger>
          <TabsTrigger value="split">Split</TabsTrigger>
        </TabsList>
      </Tabs>
      {files.length ? (
        files.map((file) => (
          <section
            key={file.path}
            id={`change-file-${file.path}`}
            data-selected={file.path === selected || undefined}
          >
            <DiffView file={file} mode={mode} />
          </section>
        ))
      ) : (
        <p>No file diff available in this comparison.</p>
      )}
    </section>
  );
}
