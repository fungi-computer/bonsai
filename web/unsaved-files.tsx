import { useState, useSyncExternalStore } from "react";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import type { z } from "zod";
import { Button } from "@fungi.computer/caps/components/button";
import { DataList, DataRow } from "@fungi.computer/caps/components/data-list";
import { toast } from "@fungi.computer/caps/components/toaster";
import {
  unsavedFileResult,
  unsavedFiles,
  type unsavedFileInput,
} from "../shared/contract.js";
import { useUnsavedFiles } from "./api.js";
import { saveRefusal } from "./first-issue.js";
import { reportCaughtError } from "./parts.js";
import { callMethod } from "./transport.js";

type UnsavedFile = z.output<typeof unsavedFiles>["files"][number];

// Revisions waiting out their Undo: kept outside the row, which may be redrawn.
const thrownAway = new Set<number>();
const redraws = new Set<() => void>();
function markThrown(revision: number, thrown: boolean): void {
  if (thrown) thrownAway.add(revision);
  else thrownAway.delete(revision);
  for (const redraw of redraws) redraw();
}
function watchThrown(redraw: () => void): () => void {
  redraws.add(redraw);
  return () => {
    redraws.delete(redraw);
  };
}

/**
 * Text someone pressed Save on that never reached the project, because they may
 * no longer save here. Everyone who can read the project sees it and why.
 */
export function UnsavedFiles({
  repo,
  branch,
}: {
  repo: string;
  branch: string;
}) {
  const unsaved = useUnsavedFiles(repo, branch, true);
  if (unsaved.data === undefined || unsaved.data.files.length === 0)
    return null;
  return (
    <section aria-label="Not saved to the project" className="bonsai-unsaved">
      <DataList density="compact">
        {unsaved.data.files.map((file) => (
          <UnsavedRow
            key={file.revision}
            repo={repo}
            branch={branch}
            file={file}
          />
        ))}
      </DataList>
    </section>
  );
}

function UnsavedRow({
  repo,
  branch,
  file,
}: {
  repo: string;
  branch: string;
  file: UnsavedFile;
}) {
  const client = useQueryClient();
  const [shown, setShown] = useState(false);
  const [busy, setBusy] = useState(false);
  const thrown = useSyncExternalStore(watchThrown, () =>
    thrownAway.has(file.revision),
  );
  const { path, revision } = file;
  const text = useQuery({
    queryKey: ["unsaved", repo, branch, path, revision],
    enabled: shown,
    queryFn: async () => {
      const read = await callMethod(
        "files.unsaved",
        { repo, branch, path },
        unsavedFiles,
      );
      return read.files.find((one) => one.revision === revision)?.text ?? null;
    },
  });
  const settle = async (
    action: z.output<typeof unsavedFileInput>["action"],
  ) => {
    setBusy(true);
    try {
      const result = await callMethod(
        "files.settleUnsaved",
        { repo, branch, path, revision, action },
        unsavedFileResult,
      );
      if (result.kind === "conflict")
        throw new Error(
          `${path} was not saved: you have changes of your own in it that aren't in the project yet.`,
        );
      if (result.kind === "refused" || result.kind === "failed")
        throw new Error(`${path} was not saved: ${saveRefusal(result)}.`);
    } catch (cause) {
      reportCaughtError(cause);
    } finally {
      setBusy(false);
      await Promise.all(
        ["unsaved", "blob", "files"].map((key) =>
          client.invalidateQueries({ queryKey: [key, repo] }),
        ),
      );
      markThrown(revision, false);
    }
  };
  // Nothing brings thrown text back, so it is only thrown once Undo has gone.
  // A page closed before then keeps the text.
  const throwAway = () => {
    markThrown(revision, true);
    let undone = false;
    const commit = () => {
      if (!undone) void settle("discard");
    };
    toast(`Threw away a member's change to ${path}`, {
      id: `unsaved:${repo}:${String(revision)}`,
      duration: 8000,
      closeButton: true,
      action: {
        label: "Undo",
        onClick: () => {
          undone = true;
          markThrown(revision, false);
        },
      },
      onAutoClose: commit,
      onDismiss: commit,
    });
  };
  if (thrown) return null;
  return (
    <>
      <DataRow className="bonsai-unsaved-row">
        <span>
          A member&apos;s change to {path} wasn&apos;t saved to the project:
          they weren&apos;t allowed to save there at that moment.
        </span>
        <span className="bonsai-unsaved-actions">
          <Button
            variant="outline"
            size="sm"
            aria-expanded={shown}
            onClick={() => {
              setShown(!shown);
            }}
          >
            {shown ? "Hide text" : "Show text"}
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() => {
              void settle("save");
            }}
          >
            Save as mine
          </Button>
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={throwAway}
          >
            Throw away
          </Button>
        </span>
      </DataRow>
      {shown && text.data !== undefined && text.data !== null ? (
        <pre className="overflow-x-auto whitespace-pre text-sm">
          {text.data}
        </pre>
      ) : null}
    </>
  );
}
