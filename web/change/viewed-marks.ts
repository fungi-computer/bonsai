import * as z from "zod";
import { AppStorageError, type AppStorage } from "@fungi.computer/agar/storage";

/** The App storage key Bonsai declares for each person's viewed files. */
export const viewedMarksKey = "viewed-files";
/** The size package.json declares for that key. */
export const viewedMarksMaxBytes = 32_768;
const saveAttempts = 4;

export type MarksStorage = Pick<AppStorage, "read" | "write">;
const savedMarks = z.strictObject({
  /** The change worked on last comes first. */
  changes: z.array(
    z.strictObject({ scope: z.string(), paths: z.array(z.string()) }),
  ),
});
type SavedMarks = z.output<typeof savedMarks>;

async function read(storage: MarksStorage) {
  const { member } = await storage.read(viewedMarksKey);
  const saved = savedMarks.safeParse(member?.value ?? { changes: [] });
  if (!saved.success)
    console.warn("Bonsai's saved viewed marks are unreadable", saved.error);
  return {
    marks: saved.success ? saved.data : { changes: [] },
    revision: member?.revision ?? null,
  };
}

/** Forget the oldest marks until the rest fit the declared size. */
function fitted({ changes }: SavedMarks): SavedMarks {
  const kept = changes.map((change) => ({ ...change }));
  const size = () =>
    new TextEncoder().encode(JSON.stringify({ changes: kept })).byteLength;
  while (size() > viewedMarksMaxBytes) {
    const oldest = kept.at(-1);
    if (oldest === undefined) break;
    if (kept.length > 1) kept.pop();
    else oldest.paths = oldest.paths.slice(1);
  }
  return { changes: kept };
}

/** The paths this person marked viewed at one exact proposed head. */
export async function readViewedPaths(
  storage: MarksStorage,
  scope: string,
): Promise<readonly string[]> {
  const { marks } = await read(storage);
  return marks.changes.find((change) => change.scope === scope)?.paths ?? [];
}

/** Save one mark over whatever another window saved meanwhile. */
async function save(
  storage: MarksStorage,
  scope: string,
  path: string,
  viewed: boolean,
): Promise<void> {
  for (let attempt = 1; ; attempt += 1) {
    const { marks, revision } = await read(storage);
    const others = marks.changes.filter((change) => change.scope !== scope);
    const paths = (
      marks.changes.find((change) => change.scope === scope)?.paths ?? []
    ).filter((saved) => saved !== path);
    if (viewed) paths.push(path);
    try {
      await storage.write({
        key: viewedMarksKey,
        scope: "member",
        basedOn: revision,
        value: fitted({
          changes: paths.length === 0 ? others : [{ scope, paths }, ...others],
        }),
      });
      return;
    } catch (cause) {
      const moved =
        cause instanceof AppStorageError && cause.code === "conflict";
      if (!moved || attempt === saveAttempts) throw cause;
    }
  }
}

let saves: Promise<void> = Promise.resolve();

/** Save marks one at a time, in the order the person made them. */
export function saveViewedPath(
  ...input: Parameters<typeof save>
): Promise<void> {
  const saved = saves.then(() => save(...input));
  saves = saved.then(
    () => undefined,
    () => undefined,
  );
  return saved;
}
