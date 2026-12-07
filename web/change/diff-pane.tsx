import { useEffect, useState } from "react";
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
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        !(event.key === "j" || event.key === "k")
      )
        return;
      if (
        event.target instanceof HTMLElement &&
        event.target.closest(
          "input,textarea,select,[contenteditable=true],[role=textbox]",
        )
      )
        return;
      const position = files.findIndex((file) => file.path === selected);
      const next = files[position + (event.key === "j" ? 1 : -1)];
      if (next) {
        event.preventDefault();
        select(next.path);
      }
    };
    document.addEventListener("keydown", keydown);
    return () => {
      document.removeEventListener("keydown", keydown);
    };
  }, [files, selected, select]);
  return (
    <section className="change-diff-pane" aria-label="Diff">
      <Tabs
        value={mode}
        onValueChange={(value) => {
          setMode(value === "split" ? "split" : "unified");
        }}
      >
        <TabsList
          aria-label="Diff layout"
          className="change-tab-list change-diff-toolbar"
        >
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
