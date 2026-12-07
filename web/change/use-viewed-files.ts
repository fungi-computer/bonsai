import { useEffect, useMemo, useState } from "react";
import * as z from "zod";
import type { FileDiff } from "../../shared/contract.js";
import { reportCaughtError } from "../parts.js";

export type ViewedFiles = Readonly<{
  viewed: ReadonlySet<string>;
  mark: (path: string, viewed: boolean) => void;
}>;

type ViewedState = { scope: string; paths: ReadonlySet<string> };

function storageMessage(action: "read" | "save", cause: unknown) {
  const message =
    cause instanceof z.ZodError
      ? (cause.issues[0]?.message ??
        "internal error, ref bonsai-viewed-storage")
      : cause instanceof Error
        ? cause.message
        : "internal error, ref bonsai-viewed-storage";
  return `Browser could not ${action} viewed marks: ${message}`;
}

/** Viewed marks belong to this viewer and exact proposed head, never to the Change's policy. */
export function useViewedFiles(
  repo: string,
  number: number,
  head: string,
  files: readonly FileDiff[],
): ViewedFiles {
  const scope = `${repo}#${String(number)}@${head}`;
  const paths = useMemo(() => files.map((file) => file.path), [files]);
  const [stored, setStored] = useState<ViewedState>({
    scope,
    paths: new Set(),
  });
  useEffect(() => {
    const viewed = new Set<string>();
    // One unreadable stored value must not wipe the other viewed marks.
    for (const path of paths) {
      try {
        const value = localStorage.getItem(`${scope}:${path}`);
        if (value !== null && z.boolean().parse(JSON.parse(value)))
          viewed.add(path);
      } catch (cause) {
        reportCaughtError(new Error(storageMessage("read", cause), { cause }));
      }
    }
    setStored({ scope, paths: viewed });
  }, [scope, paths]);
  return {
    viewed: stored.scope === scope ? stored.paths : new Set(),
    mark: (path, selected) => {
      setStored((current) => {
        const viewed = new Set(current.scope === scope ? current.paths : []);
        if (selected) viewed.add(path);
        else viewed.delete(path);
        return { scope, paths: viewed };
      });
      try {
        localStorage.setItem(`${scope}:${path}`, JSON.stringify(selected));
      } catch (cause) {
        reportCaughtError(new Error(storageMessage("save", cause), { cause }));
      }
    },
  };
}
