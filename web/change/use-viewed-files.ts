import { useEffect, useMemo, useState } from "react";
import type { FileDiff } from "../../shared/contract.js";
import { personStorage } from "../transport.js";
import { readViewedPaths, saveViewedPath } from "./viewed-marks.js";

export type ViewedFiles = Readonly<{
  viewed: ReadonlySet<string>;
  mark: (path: string, viewed: boolean) => void;
}>;

type ViewedState = Readonly<{
  scope: string;
  saved: readonly string[];
  /** Marks made here, which win over a read that answers later. */
  made: ReadonlyMap<string, boolean>;
}>;

const none: ReadonlySet<string> = new Set();

/**
 * Viewed marks belong to this viewer and exact proposed head, never to the
 * Change's policy. They live in the person's App storage: an App's sandbox has
 * no browser storage. They are a convenience, so a host that cannot keep them
 * leaves them working for this visit and never interrupts the review.
 */
export function useViewedFiles(
  repo: string,
  number: number,
  head: string,
  files: readonly FileDiff[],
): ViewedFiles {
  const scope = `${repo}#${String(number)}@${head}`;
  const [state, setState] = useState<ViewedState>({
    scope,
    saved: [],
    made: new Map(),
  });
  useEffect(() => {
    let current = true;
    setState((before) =>
      before.scope === scope ? before : { scope, saved: [], made: new Map() },
    );
    const storage = personStorage();
    if (head !== "" && storage !== null)
      readViewedPaths(storage, scope).then(
        (saved) => {
          if (current)
            setState((before) =>
              before.scope === scope ? { ...before, saved } : before,
            );
        },
        (cause: unknown) => {
          console.warn("Bonsai could not read viewed marks", cause);
        },
      );
    return () => {
      current = false;
    };
  }, [scope, head]);
  const viewed = useMemo(() => {
    if (state.scope !== scope) return none;
    const saved = new Set(state.saved);
    return new Set(
      files
        .map((file) => file.path)
        .filter((path) => state.made.get(path) ?? saved.has(path)),
    );
  }, [state, scope, files]);
  return {
    viewed,
    mark: (path, selected) => {
      setState((before) => {
        const same = before.scope === scope;
        return {
          scope,
          saved: same ? before.saved : [],
          made: new Map(same ? before.made : []).set(path, selected),
        };
      });
      const storage = personStorage();
      if (storage !== null)
        saveViewedPath(storage, scope, path, selected).catch(
          (cause: unknown) => {
            console.warn("Bonsai could not save a viewed mark", cause);
          },
        );
    },
  };
}
