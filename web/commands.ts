import { registerCatalog } from "@fungi.computer/agar";
import { useEffect, useRef } from "react";
import {
  repositoryCommandList,
  type RepositoryCommandId,
} from "./command-catalog.js";
import { repositoryCommands } from "./transport.js";

/** Only the visible repository part contributes its actions. A selection change
 * updates the target without tearing down a pending navigation sequence. */
export function useRepositoryCommands(
  actions: Readonly<
    Partial<Record<RepositoryCommandId, (() => void) | undefined>>
  >,
) {
  const commands = repositoryCommands();
  const current = useRef(actions);
  current.current = actions;
  const active = Object.entries(actions)
    .filter(([, action]) => action !== undefined)
    .map(([id]) => id)
    .join(",");
  useEffect(() => {
    if (!commands) return;
    const ids = new Set(active.split(","));
    return registerCatalog(
      commands,
      repositoryCommandList((id) => {
        current.current[id]?.();
      }).filter((command) => ids.has(command.id)),
    );
  }, [commands, active]);
}
