import {
  AppMethodRefusal,
  MAX_APP_REPLY_BYTES,
} from "@fungi.computer/agar/backend-definition";
import { appGitBlobTooLargeErrorSchema } from "@fungi.computer/agar/git-blob-refusal";
import { diff as diffSchema } from "../shared/contract.js";
import type { BonsaiState } from "./state.js";
/**
 * Tree and line diffs computed from git objects. Identical subtree hashes are
 * skipped, so a diff only reads the objects that changed.
 */
import { diffLines } from "diff";
import type { Diff, FileDiff } from "../shared/contract.js";
import type { TreeEntry } from "@fungi.computer/agar/roles/files";
import type { GitStore } from "./git.js";

/** Existing document and immutable-detail bound shared by projection assembly. */
export const READ_COPY_BYTES = 512_000;

const MAX_FILES = 200;
const MAX_DIFF_BYTES = 200_000;
/** Encoded text one whole diff may carry: a diff is stored as one read-copy
 * row (512 KB), so the files' texts share this bound with their metadata. */
const MAX_DIFF_TEXT_BYTES = 384_000;
const encoder = new TextEncoder();
const BLOB_READS_AT_ONCE = 8;
const decoder = new TextDecoder("utf-8", { fatal: true });

export type PathChange = Readonly<{
  path: string;
  before: string | null;
  after: string | null;
}>;

export function isBinary(bytes: Uint8Array): boolean {
  const sample = bytes.subarray(0, 8000);
  if (sample.includes(0)) return true;
  try {
    decoder.decode(sample.length === bytes.length ? bytes : sample);
    return false;
  } catch {
    return sample.length === bytes.length;
  }
}

export function decodeText(
  bytes: Uint8Array,
):
  | Readonly<{ kind: "text"; text: string }>
  | Readonly<{ kind: "invalid-utf8" }> {
  try {
    return { kind: "text", text: decoder.decode(bytes) };
  } catch (error) {
    if (error instanceof TypeError) return { kind: "invalid-utf8" };
    throw error;
  }
}

/**
 * Paths whose blob changed between two trees (null tree = empty).
 *
 * Subtrees are read one at a time: a read-copy frame stops at its provider
 * budget, and each completed read is kept by the projection store, so a diff
 * too large for one frame advances across foreground pages instead of
 * launching every read at once and keeping none of them.
 */
export async function changedPaths(
  store: GitStore,
  repo: string,
  before: string | null,
  after: string | null,
  prefix = "",
): Promise<PathChange[]> {
  if (before === after) return [];
  const [left, right] = await Promise.all([
    before === null ? [] : store.tree(repo, before),
    after === null ? [] : store.tree(repo, after),
  ]);
  if (left === null || right === null)
    throw new AppMethodRefusal(
      "unavailable",
      "Git tree is unavailable. Try again in a moment.",
    );
  const index = (entries: readonly TreeEntry[]) =>
    new Map(entries.map((entry) => [entry.name, entry]));
  const oldEntries = index(left);
  const newEntries = index(right);
  const names = [
    ...new Set([...oldEntries.keys(), ...newEntries.keys()]),
  ].sort();
  const nested: {
    before: string | null;
    after: string | null;
    prefix: string;
  }[] = [];
  const changes: PathChange[] = [];
  for (const name of names) {
    const a = oldEntries.get(name);
    const b = newEntries.get(name);
    if (a?.hash === b?.hash && a?.type === b?.type) continue;
    const path = prefix + name;
    const aTree = a?.type === "tree" ? a.hash : null;
    const bTree = b?.type === "tree" ? b.hash : null;
    if (aTree !== null || bTree !== null)
      nested.push({ before: aTree, after: bTree, prefix: `${path}/` });
    const aBlob = a?.type === "blob" ? a.hash : null;
    const bBlob = b?.type === "blob" ? b.hash : null;
    if (aBlob !== bBlob) changes.push({ path, before: aBlob, after: bBlob });
  }
  for (const subtree of nested)
    changes.push(
      ...(await changedPaths(
        store,
        repo,
        subtree.before,
        subtree.after,
        subtree.prefix,
      )),
    );
  return changes.sort((x, y) => x.path.localeCompare(y.path));
}

/** Read a display side, preserving only a measured blob-size refusal. */
async function diffBlob(store: GitStore, repo: string, hash: string | null) {
  if (hash === null) return { bytes: new Uint8Array(), size: null };
  try {
    const bytes = await store.blob(repo, hash);
    return { bytes, size: bytes?.byteLength ?? null };
  } catch (cause) {
    const refusal = appGitBlobTooLargeErrorSchema.safeParse(cause);
    if (!refusal.success) throw cause;
    return { bytes: null, size: refusal.data.byteLength };
  }
}

async function fileDiff(
  store: GitStore,
  repo: string,
  change: PathChange,
): Promise<FileDiff> {
  const [beforeBlob, afterBlob] = await Promise.all([
    diffBlob(store, repo, change.before),
    diffBlob(store, repo, change.after),
  ]);
  const oldBytes = beforeBlob.bytes;
  const newBytes = afterBlob.bytes;
  const status =
    change.before === null
      ? "added"
      : change.after === null
        ? "removed"
        : "modified";
  const base = {
    path: change.path,
    oldPath: null,
    status,
    additions: 0,
    deletions: 0,
    binary: false,
    truncated: false,
    oldText: null,
    newText: null,
  } satisfies FileDiff;
  const omitted = {
    ...base,
    sizes: { before: beforeBlob.size, after: afterBlob.size },
  };
  if (oldBytes === null || newBytes === null)
    return { ...omitted, truncated: true };
  if (isBinary(oldBytes) || isBinary(newBytes))
    return { ...omitted, binary: true };
  if (oldBytes.length + newBytes.length > MAX_DIFF_BYTES)
    return { ...omitted, truncated: true };
  const before = decodeText(oldBytes);
  const after = decodeText(newBytes);
  if (before.kind === "invalid-utf8" || after.kind === "invalid-utf8")
    return { ...omitted, binary: true };
  const oldText = before.text;
  const newText = after.text;
  let additions = 0;
  let deletions = 0;
  for (const part of diffLines(oldText, newText)) {
    if (part.added) additions += part.count;
    else if (part.removed) deletions += part.count;
  }
  return { ...base, additions, deletions, oldText, newText };
}

/** Keep a display prefix inside its existing document bound, retaining earliest text first. */
function boundDiff(
  diff: Diff,
  enclosingBytes: number,
  maximumBytes: number,
): number {
  const files = diff.files;
  const originalCount = files.length;
  let remaining = MAX_DIFF_TEXT_BYTES;
  for (let index = 0; index < files.length; index++) {
    const file = files[index];
    if (file === undefined || (file.oldText === null && file.newText === null))
      continue;
    const bytes = encoder.encode(
      JSON.stringify([file.oldText, file.newText]),
    ).byteLength;
    if (bytes > remaining)
      files[index] = { ...file, truncated: true, oldText: null, newText: null };
    else remaining -= bytes;
  }
  let fileBytes = encoder.encode(JSON.stringify(files)).byteLength;
  const bytes = () =>
    enclosingBytes +
    fileBytes +
    encoder.encode(JSON.stringify({ ...diff, files: null })).byteLength -
    4;
  for (
    let index = files.length - 1;
    bytes() > maximumBytes && index >= 0;
    index--
  ) {
    const file = files[index];
    if (file === undefined || (file.oldText === null && file.newText === null))
      continue;
    const omitted = { ...file, truncated: true, oldText: null, newText: null };
    fileBytes +=
      encoder.encode(JSON.stringify(omitted)).byteLength -
      encoder.encode(JSON.stringify(file)).byteLength;
    files[index] = omitted;
  }
  while (bytes() > maximumBytes && files.length > 0) {
    const last = files.at(-1);
    if (last === undefined) break;
    fileBytes -=
      encoder.encode(JSON.stringify(last)).byteLength +
      (files.length > 1 ? 1 : 0);
    files.pop();
    diff.additions -= last.additions;
    diff.deletions -= last.deletions;
    diff.omittedFiles++;
  }
  if (bytes() > maximumBytes)
    throw new AppMethodRefusal(
      "unavailable",
      "This display's metadata is too large to show.",
    );
  return originalCount - files.length;
}

/** Account for the actual generated method wrapper and all caller-specific fields. */
export function displayReply<Value extends { diff: Diff }>(
  value: Value,
): Value {
  const diff = { ...value.diff, files: [...value.diff.files] };
  const reply = { ...value, diff };
  const enclosingBytes =
    encoder.encode(
      JSON.stringify({ kind: "ok", value: { ...reply, diff: null } }),
    ).byteLength - 4;
  boundDiff(diff, enclosingBytes, MAX_APP_REPLY_BYTES);
  return reply;
}

function completedDiff(files: FileDiff[], totalFiles: number): Diff {
  return {
    files,
    additions: files.reduce((sum, file) => sum + file.additions, 0),
    deletions: files.reduce((sum, file) => sum + file.deletions, 0),
    omittedFiles: totalFiles - files.length,
  };
}

/** A complete traversal and one bounded progress document for an immutable tree pair. */
export async function treeDiff(
  store: GitStore,
  repo: string,
  before: string | null,
  after: string | null,
  state: Pick<BonsaiState, "copies" | "repositoryGeneration">,
  enclosingBytes = 0,
): Promise<Diff> {
  // A non-null tree that is unavailable is not an empty side. Do not read or
  // publish a saved prefix until this traversal has established its sequence.
  const changes = await changedPaths(store, repo, before, after);
  const listed = changes.slice(0, MAX_FILES);
  const copies = state.copies.open(
    "bonsai-diff-progress",
    diffSchema.extend({ files: diffSchema.shape.files.max(MAX_FILES) }),
  );
  const scope = [repo, state.repositoryGeneration(repo), before, after];
  const digest = new Uint8Array(
    await crypto.subtle.digest(
      "SHA-256",
      encoder.encode(JSON.stringify(scope)),
    ),
  );
  const key = Array.from(digest, (byte) =>
    byte.toString(16).padStart(2, "0"),
  ).join("");
  const saved = copies.read(key);
  const files = saved.kind === "ready" ? [...saved.value.files] : [];
  for (
    let start = files.length;
    start < listed.length;
    start += BLOB_READS_AT_ONCE
  ) {
    const batch = await Promise.all(
      listed
        .slice(start, start + BLOB_READS_AT_ONCE)
        .map((change) => fileDiff(store, repo, change)),
    );
    store.signal?.throwIfAborted();
    files.push(...batch);
    const progress = completedDiff(files, changes.length);
    const metadataFull = boundDiff(progress, 0, READ_COPY_BYTES) > 0;
    copies.write(key, after ?? before, progress);
    if (metadataFull) break;
  }
  // The tighter enclosing document must not mutate the shared progress value.
  const result = completedDiff([...files], changes.length);
  boundDiff(result, enclosingBytes, READ_COPY_BYTES);
  return result;
}

const MAX_PATHS = 3000;

/** Every path under a tree, directories with a trailing slash, bounded. */
export async function listPaths(
  store: GitStore,
  repo: string,
  tree: string,
): Promise<{ paths: string[]; truncated: boolean }> {
  const paths: string[] = [];
  let level: { hash: string; prefix: string }[] = [{ hash: tree, prefix: "" }];
  while (level.length > 0 && paths.length < MAX_PATHS) {
    const listings = await Promise.all(
      level.map(async (item) => ({
        prefix: item.prefix,
        entries: (await store.tree(repo, item.hash)) ?? [],
      })),
    );
    const next: { hash: string; prefix: string }[] = [];
    for (const listing of listings)
      for (const entry of listing.entries) {
        if (entry.type === "commit") continue;
        const path = `${listing.prefix}${entry.name}`;
        if (entry.type === "tree") {
          paths.push(`${path}/`);
          next.push({ hash: entry.hash, prefix: `${path}/` });
        } else paths.push(path);
      }
    level = next;
  }
  return {
    paths: paths.slice(0, MAX_PATHS),
    truncated: paths.length >= MAX_PATHS,
  };
}
