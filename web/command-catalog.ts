import manifest from "../package.json" with { type: "json" };

/** Every repository command a Bonsai page can run. A misspelled action key
 * does not compile, and the Release must declare exactly this list. */
const REPOSITORY_COMMAND_IDS = [
  "code",
  "commits",
  "changes",
  "issues",
  "activity",
  "settings",
  "clone",
  "next-commit",
  "previous-commit",
  "open-commit",
  "previous-change",
  "next-change",
  "next-file",
  "previous-file",
] as const;
export type RepositoryCommandId = (typeof REPOSITORY_COMMAND_IDS)[number];

/** The Release's words and keys for each command, with what it runs. */
export function repositoryCommandList(run: (id: RepositoryCommandId) => void) {
  return REPOSITORY_COMMAND_IDS.flatMap((id) =>
    manifest.fungi.app.commands
      .filter((command) => command.id === id)
      .map((command) => ({
        ...command,
        id,
        handler: () => {
          run(id);
        },
      })),
  );
}
