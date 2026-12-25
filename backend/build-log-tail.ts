/** A toast shows about 320 characters, and a build fails at the end of its log. */
const shown = 250;

/** The refusal for a build that did not pass, keeping the end of its log. */
export function failedBuildSentence(log: string | null): string {
  const said = log?.trim() ?? "";
  if (said === "") return "The build did not pass.";
  if (said.length <= shown)
    return `The build did not pass. Its log ends: ${said}`;
  // Start the tail at a word, when it has one.
  const tail = said.slice(-shown - 1);
  const space = tail.search(/\s/u);
  return `The build did not pass. Its log ends: \u2026${tail.slice(space < 0 ? 1 : space + 1)}`;
}
