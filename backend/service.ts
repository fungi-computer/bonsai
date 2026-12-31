import {
  decodeGillOptionsResponse,
  type GillOptionsResponse,
} from "@fungi.computer/gills";
import type { PickerOptionsInput } from "../shared/picker-options.js";
import { readRepositoryRefs } from "./repository-copy.js";
import {
  copyListSnapshot,
  readCopyPageOffset,
  sliceReadCopyPage,
} from "./read-copy-page.js";
/**
 * Bonsai's operations, independent of how they are called: App methods (for
 * Agents and the host), the App's own UI, and push facts from the host all
 * land here. Git goes through the GIT binding, events leave through the
 * host's emit, and state lives in the App's SQLite.
 */
import * as z from "zod";
import type { AppMethodCallContext } from "@fungi.computer/puffball/app-method-runtime";
import { replayKey } from "@fungi.computer/cairn";
import {
  appGitPushFactSchema,
  type AppGitPushFact,
  type GitRefUpdate,
} from "@fungi.computer/agar/git";
import { ReadCopyBudgetExceeded } from "@fungi.computer/agar/read-copy";
import type { EventSink } from "@fungi.computer/oyster/git";
import type {
  Activity,
  CommitDetail,
  Graph,
  IssueFiles,
  RepoSummary,
  ReadCopyPageInput,
  Ref,
} from "../shared/contract.js";
import type {
  Commit,
  CommitPage,
  FileContent,
  FileList,
  TreeListing,
} from "@fungi.computer/agar/roles/files";
import { activityEnvelope, type HookEvent } from "../shared/hooks.js";
import { commitFiles } from "@fungi.computer/agar/git-commit";
import { forkOwnerSlug } from "../shared/actors.js";
import { repoNameProblem } from "../shared/repo-name.js";
import { changeCopyKey, drainOutbox } from "./state.js";
import {
  AppMethodFault,
  AppMethodRefusal,
} from "@fungi.computer/agar/backend-definition";
import { reconcilePush } from "./changes.js";
import { refreshChangeCopy } from "./change-copy.js";
import { refreshRepositoryCopy } from "./repository-copy.js";
import { reachableCommits, projectionStore } from "./history.js";
import { changedPaths, decodeText, listPaths } from "./diff.js";
import { readCopyFrame, treeAt, type GitStore, type RepoInfo } from "./git.js";
import {
  listFilesCopy,
  listTreeCopy,
  readFileCopy,
  invalidateFilesCopies,
  filesCopyRequests,
  refreshFilesCopy,
} from "./files-copy.js";
import {
  readGraph,
  readCommits,
  readCommitDetail,
  invalidateGraphCommitCopies,
  graphCommitCopyKeys,
  refreshGraphCommitCopies,
  rebuildGraphCommitCopy,
} from "./graph-commit-copies.js";
import type { ActorKind, NewActivity, BonsaiState } from "./state.js";

/**
 * Who is acting, as the host attributes the call. `soleMember` is the host's
 * attestation that this person is currently their Team's only member; Bonsai
 * never infers it from the people it has seen.
 */
export type BonsaiActor = Readonly<{
  name: string;
  kind: ActorKind;
  soleMember?: true;
}>;

/** The host's EVENTS binding (Oyster's EventSink). */
export type { EventSink };

export type Bonsai = Readonly<{
  store: GitStore;
  state: BonsaiState;
  events: EventSink;
}>;

const MAX_ISSUE_FILES = 200;
const MAX_ISSUE_BYTES = 64_000;
const HEX40 = /^[0-9a-f]{40}$/u;
const ZERO = "0".repeat(40);

const recordedResult = z.literal(true);

/** Record activity and durable envelopes in the same local transaction. */
async function publish(
  bonsai: Bonsai,
  event: NewActivity,
  mutate?: () => void,
): Promise<void> {
  const cloneUrl = await bonsai.store.cloneUrl(event.repo);
  bonsai.state.transition(
    `activity:${replayKey()}`,
    JSON.stringify(event),
    recordedResult,
    () => {
      mutate?.();
      return {
        result: true,
        events: activityEvents(bonsai, bonsai.state.record(event), cloneUrl),
      };
    },
  );
}

function activityEvents(
  bonsai: Bonsai,
  stored: Activity,
  cloneUrl: string,
): HookEvent[] {
  return [
    activityEnvelope(stored, {
      name: stored.repo,
      canonical: bonsai.state.canonicalOf(stored.repo),
      cloneUrl,
    }),
  ];
}

function known(bonsai: Bonsai, name: string): RepoSummary {
  const summary = bonsai.state.repo(name);
  if (summary === null)
    throw new AppMethodRefusal("not_found", `No repository ${name}`);
  return summary;
}

async function resolve(
  store: GitStore,
  repo: string,
  ref: string,
): Promise<Commit> {
  const commit = HEX40.test(ref)
    ? await store.commit(repo, ref)
    : ((await store.log(repo, ref, 1))[0] ?? null);
  if (commit === null)
    throw new AppMethodRefusal("not_found", `Unknown ref ${ref}`);
  return commit;
}

export function listRepos(bonsai: Bonsai): RepoSummary[] {
  return bonsai.state.repos();
}

/** Repository placement choices come solely from the saved local catalog. */
export async function repositoryOptions(
  bonsai: Bonsai,
  input: PickerOptionsInput,
): Promise<GillOptionsResponse> {
  const rows = bonsai.state.repositoryOptions();
  const snapshot = await copyListSnapshot(
    rows.map((row) => [row.name, row.description]),
  );
  const scope = JSON.stringify(["repos.options"]);
  const selected = sliceReadCopyPage(
    rows,
    input.limit,
    readCopyPageOffset(input.after, scope, snapshot),
    scope,
    snapshot,
  );
  const result: GillOptionsResponse = {
    options: selected.items.map((row) => {
      const option: GillOptionsResponse["options"][number] = {
        value: row.name,
        label: row.name,
      };
      return row.description === null
        ? option
        : { ...option, detail: row.description };
    }),
  };
  return decodeGillOptionsResponse(
    selected.next === null ? result : { ...result, next: selected.next },
  );
}

/** Branch choices never rebuild or bypass the durable saved-ref readiness gate. */
export async function branchOptions(
  bonsai: Bonsai,
  input: PickerOptionsInput,
): Promise<GillOptionsResponse> {
  const repo = input.params.repo;
  if (!repo)
    throw new AppMethodRefusal(
      "invalid",
      "Choose a repository before choosing a branch.",
    );
  const choices = () =>
    readRepositoryRefs(bonsai, repo)
      .refs.filter(
        (ref) =>
          ref.name.startsWith("refs/heads/") &&
          ref.name.length - "refs/heads/".length <= 256,
      )
      .sort((a, b) => (a.name === b.name ? 0 : a.name < b.name ? -1 : 1));
  const refs = choices();
  const identity = (rows: typeof refs) =>
    rows.map((row) => [row.name, row.hash]);
  const identityJson = JSON.stringify(identity(refs));
  const snapshot = await copyListSnapshot(identity(refs));
  const scope = JSON.stringify(["branches.options", repo]);
  const selected = sliceReadCopyPage(
    refs,
    input.limit,
    readCopyPageOffset(input.after, scope, snapshot),
    scope,
    snapshot,
  );
  if (JSON.stringify(identity(choices())) !== identityJson)
    throw new AppMethodRefusal(
      "conflict",
      "Branch options changed; restart from the first page.",
    );
  const result: GillOptionsResponse = {
    options: selected.items.map((ref) => {
      const name = ref.name.slice("refs/heads/".length);
      return { value: name, label: name };
    }),
  };
  return decodeGillOptionsResponse(
    selected.next === null ? result : { ...result, next: selected.next },
  );
}

/**
 * How long one attempt holds a project's name: just over the longest time a host
 * gives one App call. An attempt that broke off frees the name after that.
 */
const CREATION_MS = 120_000;

export async function createRepo(
  bonsai: Bonsai,
  actor: BonsaiActor,
  input: { name: string; description: string; readme?: boolean },
): Promise<RepoSummary> {
  if (actor.kind !== "human")
    throw new AppMethodRefusal("forbidden", "Only people create repositories");
  assertRepoName(input.name);
  const attempt = replayKey();
  bonsai.state.beginRepoCreation(input.name, attempt, Date.now() + CREATION_MS);
  try {
    const revision = bonsai.state.repositoryRefStatus(input.name).revision;
    const info = await bonsai.store.create(input.name, input.description);
    if (input.readme === true) await commitReadme(bonsai, actor, input, info);
    return await recordRepo(
      bonsai,
      actor,
      input,
      info.defaultBranch,
      revision,
      () => {
        if (!bonsai.state.endRepoCreation(input.name, attempt))
          throw new AppMethodRefusal(
            "conflict",
            `This took too long, and the project ${input.name} was created or claimed by someone else meanwhile.`,
          );
      },
    );
  } catch (cause) {
    bonsai.state.endRepoCreation(input.name, attempt);
    throw cause;
  }
}

/** The README a new repository starts with: its name and, when given, its purpose. */
function readmeText(name: string, description: string): string {
  return description === "" ? `# ${name}\n` : `# ${name}\n\n${description}\n`;
}

/** Write the first commit, so a new repository has content without a terminal. */
async function commitReadme(
  bonsai: Bonsai,
  actor: BonsaiActor,
  input: { name: string; description: string },
  info: { defaultBranch: string },
): Promise<void> {
  const outcome = await commitFiles(bonsai.store, {
    repository: input.name,
    branch: info.defaultBranch,
    expectedHead: null,
    changes: [
      {
        path: "README.md",
        content: new TextEncoder().encode(
          readmeText(input.name, input.description),
        ),
      },
    ],
    message: "Add README",
    author: { name: actor.name, email: `${actor.name}@bonsai.invalid` },
  });
  // Where Bonsai has no such project yet, the content is from an attempt that
  // broke off after writing it: this one takes the project over as it stands.
  if (outcome.kind === "stale" && bonsai.state.repo(input.name) !== null)
    throw new AppMethodRefusal(
      "conflict",
      "The new repository changed while its README was written",
    );
}

/** A repository name Bonsai can hold: lowercase, digits, dots, dashes; no `--`. */
export function assertRepoName(name: string): void {
  const problem = repoNameProblem(name);
  if (problem !== null) throw new AppMethodRefusal("invalid", problem);
}

/** Record a forked App's source repository, which the host already created
 * in this installation's Git, as an ordinary Bonsai repository its owner
 * edits and merges (each merge emits `change.merged`). */
export async function recordAppFork(
  bonsai: Bonsai,
  actor: BonsaiActor,
  input: { name: string; description: string },
  revision: number,
): Promise<RepoSummary> {
  const info = await bonsai.store.info(input.name);
  if (info === null)
    throw new AppMethodFault(
      "unavailable",
      "the repository couldn't be read",
      "The forked source is missing",
    );
  return recordRepo(bonsai, actor, input, info.defaultBranch, revision);
}

/** The repository-availability revision a later record must still match. */
export function repoRevision(bonsai: Bonsai, name: string): number {
  bonsai.state.assertRepoAvailable(name);
  return bonsai.state.repositoryRefStatus(name).revision;
}

async function recordRepo(
  bonsai: Bonsai,
  actor: BonsaiActor,
  input: { name: string; description: string },
  defaultBranch: string,
  revision: number,
  settle?: () => void,
): Promise<RepoSummary> {
  const refs = await bonsai.store.refs(input.name);
  const cloneUrl = await bonsai.store.cloneUrl(input.name);
  await publish(
    bonsai,
    {
      at: Date.now(),
      type: "repo.created",
      repo: input.name,
      actor: actor.name,
      data: {},
    },
    () => {
      settle?.();
      bonsai.state.assertRepoAvailable(input.name, revision);
      bonsai.state.registerRepo({
        name: input.name,
        description: input.description || null,
        parent: null,
        owner: null,
      });
      bonsai.state.seeActor(actor.name, actor.kind);
      bonsai.state.publishRepositoryRefs(
        input.name,
        revision,
        refs.find((ref) => ref.name === `refs/heads/${defaultBranch}`)?.hash ??
          null,
        {
          defaultBranch,
          refs: refs.filter((ref) => ref.name !== "HEAD"),
          cloneUrl,
          empty: refs.length === 0,
        },
      );
    },
  );
  return known(bonsai, input.name);
}

const deletions = new WeakMap<
  BonsaiState,
  Map<string, Promise<{ deleted: true }>>
>();

/** Withdraw local metadata, then retry provider cleanup under the same owner. */
export async function deleteRepo(
  bonsai: Bonsai,
  caller: AppMethodCallContext,
  name: string,
): Promise<{ deleted: true }> {
  if (caller.actor.kind !== "member" || caller.role !== "owner")
    throw new AppMethodRefusal(
      "forbidden",
      "Only the owner can delete repositories",
    );
  const active =
    deletions.get(bonsai.state) ??
    new Map<string, Promise<{ deleted: true }>>();
  deletions.set(bonsai.state, active);
  const existing = active.get(name);
  if (existing) return existing;
  const cleanup = async (): Promise<{ deleted: true }> => {
    try {
      const current = bonsai.state.repo(name);
      if ((current?.forks.length ?? 0) > 0)
        throw new AppMethodRefusal(
          "conflict",
          "Delete the repository's forks first",
        );
      if (current !== null) invalidateGraphCommitCopies(bonsai, name);
      invalidateFilesCopies(bonsai, name);
      bonsai.state.removeRepo(name);
      await bonsai.store.binding.delete(name);
      bonsai.state.completeRepoDeletion(name);
      return { deleted: true };
    } finally {
      active.delete(name);
    }
  };
  const pending = Promise.resolve().then(cleanup);
  active.set(name, pending);
  return pending;
}

/** Give an actor its own fork of a canonical repository (idempotent). */
export async function forkFor(
  bonsai: Bonsai,
  actor: BonsaiActor,
  name: string,
): Promise<RepoSummary> {
  const source = known(bonsai, name);
  if (source.parent !== null)
    throw new AppMethodRefusal("invalid", "Fork the canonical repository");
  let forkName = `${source.name}--${forkOwnerSlug(actor.name)}`;
  // Two members can land on the same pond word; the next word is theirs.
  for (
    let attempt = 1;
    !bonsai.state.forkNameAvailableTo(forkName, actor);
    attempt += 1
  )
    forkName = `${source.name}--${forkOwnerSlug(actor.name, attempt)}`;
  bonsai.state.assertRepoAvailable(forkName);
  const revision = bonsai.state.repositoryRefStatus(forkName).revision;
  const sourceRevision = bonsai.state.repositoryRefStatus(source.name).revision;
  const existing = bonsai.state.repo(forkName);
  if (existing !== null) return existing;
  if ((await bonsai.store.refs(source.name)).length === 0)
    throw new AppMethodRefusal(
      "invalid",
      "This repository needs a first commit before it can be forked.",
    );
  // The store returns an existing destination (an earlier attempt may have
  // created it before failing); adopt it only when it is a fork of source.
  const info = await bonsai.store.fork(
    source.name,
    forkName,
    `${actor.name}'s fork of ${source.name}`,
  );
  if (info.source !== source.name)
    throw new AppMethodRefusal(
      "conflict",
      `A repository named ${forkName} exists and is not a fork of ${source.name}`,
    );
  const refs = await bonsai.store.refs(forkName);
  const cloneUrl = await bonsai.store.cloneUrl(forkName);
  await publish(
    bonsai,
    {
      at: Date.now(),
      type: "fork",
      repo: source.name,
      actor: actor.name,
      data: { fork: forkName },
    },
    () => {
      bonsai.state.assertRepoAvailable(forkName, revision);
      bonsai.state.assertRepoAvailable(source.name, sourceRevision);
      known(bonsai, source.name);
      bonsai.state.registerRepo({
        name: forkName,
        description: null,
        parent: source.name,
        owner: actor.name,
        ownerKind: actor.kind,
      });
      bonsai.state.seeActor(actor.name, actor.kind);
      bonsai.state.publishRepositoryRefs(
        forkName,
        revision,
        refs.find((ref) => ref.name === `refs/heads/${info.defaultBranch}`)
          ?.hash ?? null,
        {
          defaultBranch: info.defaultBranch,
          refs: refs.filter((ref) => ref.name !== "HEAD"),
          cloneUrl,
          empty: refs.length === 0,
        },
      );
    },
  );
  return known(bonsai, forkName);
}

export async function listTree(
  bonsai: Bonsai,
  input: { repo: string; ref: string; path: string },
): Promise<TreeListing> {
  return readCopyFrame(bonsai.store, (store) =>
    listTreeCopy({ ...bonsai, store }, input),
  );
}

export async function listFiles(
  bonsai: Bonsai,
  input: { repo: string; ref: string },
): Promise<FileList> {
  return readCopyFrame(bonsai.store, (store) =>
    listFilesCopy({ ...bonsai, store }, input),
  );
}

export async function readFile(
  bonsai: Bonsai,
  input: { repo: string; ref: string; path: string },
): Promise<FileContent> {
  return readCopyFrame(bonsai.store, (store) =>
    readFileCopy({ ...bonsai, store }, input),
  );
}

export async function readIssueFiles(
  bonsai: Bonsai,
  input: { repo: string; ref: string },
): Promise<IssueFiles> {
  const repo = known(bonsai, input.repo).name;
  const store = bonsai.store;
  const commit = await resolve(store, repo, input.ref);
  const root = await treeAt(store, repo, commit, "issues");
  const files: Record<string, string> = {};
  let truncated = false;
  if (root?.type === "tree") {
    const listing = await listPaths(store, repo, root.hash);
    const markdown = listing.paths.filter((path) => path.endsWith(".md"));
    truncated = listing.truncated || markdown.length > MAX_ISSUE_FILES;
    for (const path of markdown.slice(0, MAX_ISSUE_FILES)) {
      const target = await treeAt(store, repo, commit, `issues/${path}`);
      const bytes =
        target?.type === "blob" ? await store.blob(repo, target.hash) : null;
      const text =
        bytes === null || bytes.length > MAX_ISSUE_BYTES
          ? null
          : decodeText(bytes);
      if (text?.kind === "text") files[path] = text.text;
    }
  }
  return { ref: input.ref, commit, files, truncated };
}

export async function listCommits(
  bonsai: Bonsai,
  input: { repo: string; ref: string } & ReadCopyPageInput,
): Promise<CommitPage> {
  return readCopyFrame(bonsai.store, (store) =>
    readCommits({ ...bonsai, store }, input),
  );
}

export async function getCommitDetail(
  bonsai: Bonsai,
  input: { repo: string; hash: string },
): Promise<CommitDetail> {
  return readCopyFrame(bonsai.store, (store) =>
    readCommitDetail({ ...bonsai, store }, input),
  );
}

export async function buildGraph(bonsai: Bonsai, name: string): Promise<Graph> {
  return readCopyFrame(bonsai.store, (store) =>
    readGraph({ ...bonsai, store }, name),
  );
}

export function listActivity(
  bonsai: Bonsai,
  input: { repo: string | null; limit: number; after: number },
): Activity[] {
  return bonsai.state.events(input.repo, input.limit, input.after);
}

/** Stable host principal attribution; display names never determine ownership. */
function pushActor(writer: AppGitPushFact["writer"]): BonsaiActor {
  if (writer.kind === "installation" && writer.onBehalfOf === null)
    return { name: writer.installationId, kind: "agent" };
  const actor = writer.kind === "actor" ? writer.actor : writer.onBehalfOf;
  if (actor === null) {
    // A push arrives as an event, past the method boundary that logs faults.
    console.error(
      JSON.stringify({
        event: "app_method_fault",
        level: "error",
        app: "bonsai",
        method: "git.push",
        detail: "Push caller unavailable",
      }),
    );
    throw new AppMethodFault(
      "invalid",
      "the push wasn't recorded",
      "Push caller unavailable",
    );
  }
  switch (actor.kind) {
    case "member":
      return { name: actor.memberId, kind: "human" };
    case "agent":
      return { name: actor.agentId, kind: "agent" };
    case "team-key":
      return { name: actor.keyId, kind: "key" };
  }
}

/** How often one delivery starts again because another push landed first. */
const PUSH_TRIES = 3;

/** How long a push waits for the creation of its project, and how often it looks. */
const CREATION_WAIT = { ms: 10_000, every: 250 };

/**
 * A new project's README is a push too, and it can arrive before the creation
 * that wrote it is done. False when that creation takes longer, or broke off.
 */
async function created(bonsai: Bonsai, repo: string): Promise<boolean> {
  const until = Date.now() + CREATION_WAIT.ms;
  for (;;) {
    const creation = bonsai.state.repoCreation(repo);
    if (creation === null || bonsai.state.repo(repo) !== null) return true;
    if (!creation.live || Date.now() >= until) return false;
    await new Promise((resolve) => setTimeout(resolve, CREATION_WAIT.every));
  }
}

/** The receipt that says a push was taken in; its events carry the same key. */
const pushKey = (fact: AppGitPushFact): string => `push:${fact.eventId}`;

/**
 * What became of a push: taken in, taken in while the host has not accepted all
 * its events, or not taken in because others kept landing first or its project
 * is still being created.
 */
export type ObservedPush =
  "taken-in" | "owes-events" | "overtaken" | "being-created";

/**
 * A push the host accepted for one of Bonsai's repositories. Records which
 * commits are new work (commits Bonsai already saw elsewhere, such as a fork
 * catching up with main, are not), the paths touched, and emits git.push.
 *
 * Pushes run beside each other. The first of two to one project (a repository
 * and its forks) lands; the other reads Git again and tries once more.
 */
export async function observePush(
  bonsai: Bonsai,
  raw: AppGitPushFact,
): Promise<ObservedPush> {
  const fact = appGitPushFactSchema.parse(raw);
  if (!(await created(bonsai, fact.repository))) return "being-created";
  for (let tried = 0; tried < PUSH_TRIES; tried += 1) {
    const landed = await readCopyFrame(bonsai.store, (store) => {
      const runtime = { ...bonsai, store };
      return observePushFrame(
        { ...runtime, store: projectionStore(runtime) },
        fact,
      );
    });
    if (!landed) continue;
    const sent = await drainOutbox(bonsai, { push: pushKey(fact) });
    // The host may hold an event whose answer was lost. It accepts that one
    // again only from this push, and until then it blocks what a save sends.
    return sent.kind === "deferred" && bonsai.state.owesEvents(pushKey(fact))
      ? "owes-events"
      : "taken-in";
  }
  return "overtaken";
}

/** A new branch's paths are the ones it changes from the repository's
 * default head, not its whole tree; the default branch itself, or a first
 * push, has no base. The head is read once per push, however many branches
 * it creates. */
function defaultBase(
  bonsai: Bonsai,
  repo: string,
  info: RepoInfo,
  refs: readonly Ref[],
) {
  const branch = `refs/heads/${info.defaultBranch}`;
  const head = refs.find((ref) => ref.name === branch)?.hash;
  let base: Promise<Commit | null> | undefined;
  return async (ref: string) => {
    if (ref === branch || head === undefined) return null;
    base ??= bonsai.store.commit(repo, head);
    return base;
  };
}

const HEADS_AT_ONCE = 4;

/**
 * The history of every commit a push left on a ref, each read once. A few at a
 * time: when the frame's budget ends, the finished ones are kept, so the next
 * try gets further.
 */
async function pushedHeads(
  bonsai: Bonsai,
  repo: string,
  updates: readonly GitRefUpdate[],
  toCanonical: boolean,
) {
  const hashes = [...new Set(updates.map(({ after }) => after))].filter(
    (hash) => hash !== ZERO,
  );
  const targets = new Set(
    updates
      .filter(({ ref }) => toCanonical && ref.startsWith("refs/heads/"))
      .map(({ after }) => after),
  );
  const heads = new Map<
    string,
    {
      history: readonly Commit[];
      reachable: ReadonlySet<string> | undefined;
    }
  >();
  for (let at = 0; at < hashes.length; at += HEADS_AT_ONCE)
    await Promise.all(
      hashes.slice(at, at + HEADS_AT_ONCE).map(async (hash) => {
        const [history, reachable] = await Promise.all([
          bonsai.store.log(repo, hash, 50),
          targets.has(hash)
            ? reachableCommits(bonsai.store, repo, hash)
            : undefined,
        ]);
        heads.set(hash, { history, reachable });
      }),
    );
  return heads;
}

/** A repository as Git has it now. */
async function standingOf(bonsai: Bonsai, repo: string) {
  const [info, refs] = await Promise.all([
    bonsai.store.info(repo),
    bonsai.store.refs(repo),
  ]);
  return { info, refs };
}

/**
 * When the branch moved past this push, or null while nothing newer has been
 * taken in. A push that keeps failing lets the later ones go first. Only a
 * commit left on a branch can be old: a tag or a deletion always counts.
 */
async function overtaken(
  bonsai: Bonsai,
  repo: string,
  update: GitRefUpdate,
  standing: ReadonlyMap<string, string>,
): Promise<number | null> {
  if (!update.ref.startsWith("refs/heads/") || update.after === ZERO)
    return null;
  const stands = standing.get(update.ref) ?? ZERO;
  if (stands === update.after) return null;
  const later = bonsai.state.laterPush(repo, update.ref, update.after);
  if (later === null || later.after === update.after) return null;
  const passed =
    later.after === stands ||
    (later.after !== ZERO &&
      (await reachableCommits(bonsai.store, repo, later.after)).has(
        update.after,
      ));
  return passed ? later.leftAt : null;
}

/** Whether a push's branch has moved on in a push Bonsai took in before. */
export async function pushOvertaken(
  bonsai: Bonsai,
  repo: string,
  update: GitRefUpdate,
): Promise<boolean> {
  return readCopyFrame(bonsai.store, async (store) => {
    const refs = await store.refs(repo);
    const standing = new Map(refs.map((ref) => [ref.name, ref.hash]));
    const runtime = { ...bonsai, store };
    const frame = { ...runtime, store: projectionStore(runtime) };
    return (await overtaken(frame, repo, update, standing)) !== null;
  });
}

/** Take one push in, or answer false when another push to its project landed meanwhile. */
async function observePushFrame(
  bonsai: Bonsai,
  fact: AppGitPushFact,
): Promise<boolean> {
  const key = pushKey(fact);
  const digest = JSON.stringify(fact);
  if (bonsai.state.receipt(key, digest, recordedResult) !== null) return true;
  const repo = known(bonsai, fact.repository).name;
  const refsRevision = bonsai.state.invalidateRepositoryRefs(repo);
  invalidateGraphCommitCopies(bonsai, repo);
  invalidateFilesCopies(bonsai, repo);
  const actor = pushActor(fact.writer);
  const commits: { hash: string; message: string }[] = [];
  const commitsByRef = new Map<string, string[]>();
  const pathsByRef = new Map<string, string[]>();
  const canonical = bonsai.state.canonicalOf(repo);
  const summary = known(bonsai, canonical);
  // All that follows is worked out from this state of the project.
  const newestPush = bonsai.state.newestPush(canonical);
  // Every read crosses to the host and back, so those that do not need each
  // other's answer leave together: one delivery of a push has a short time.
  const [target, own, urls, heads] = await Promise.all([
    standingOf(bonsai, canonical),
    repo === canonical ? null : standingOf(bonsai, repo),
    Promise.all(
      [...new Set([repo, canonical, ...summary.forks])].map(
        async (name) => [name, await bonsai.store.cloneUrl(name)] as const,
      ),
    ),
    pushedHeads(bonsai, repo, fact.updates, repo === canonical),
  ]);
  const repoStanding = own ?? target;
  if (target.info === null)
    throw new AppMethodRefusal("not_found", "The target repository is missing");
  if (repoStanding.info === null)
    throw new AppMethodFault(
      "not_found",
      "the repository couldn't be read",
      "Repository storage is missing",
    );
  const info = target.info;
  const repoInfo = repoStanding.info;
  const repoRefs = repoStanding.refs;
  const branchBase = defaultBase(bonsai, repo, repoInfo, repoRefs);
  for (const update of fact.updates) {
    if (update.after === ZERO) continue;
    const history = heads.get(update.after)?.history ?? [];
    const branchCommits: string[] = [];
    commitsByRef.set(update.ref, branchCommits);
    for (const commit of history) {
      if (commit.hash === update.before) break;
      branchCommits.push(commit.hash);
      commits.push({
        hash: commit.hash,
        message: commit.message.split("\n")[0] ?? "",
      });
    }
    const before =
      update.before === ZERO
        ? await branchBase(update.ref)
        : await bonsai.store.commit(repo, update.before);
    const after = history[0];
    if (after) {
      const changed = await changedPaths(
        bonsai.store,
        repo,
        before?.treeHash ?? null,
        after.treeHash,
      );
      pathsByRef.set(
        update.ref,
        changed.map(({ path }) => path),
      );
    }
  }
  const cloneUrls = new Map(urls);
  const cloneUrl = cloneUrls.get(repo);
  if (cloneUrl === undefined)
    throw new AppMethodFault(
      "not_found",
      "the repository couldn't be read",
      "Repository storage is missing",
    );
  const targetHistory = new Map<string, ReadonlySet<string>>();
  for (const { ref, after } of fact.updates) {
    const reachable = heads.get(after)?.reachable;
    if (ref.startsWith("refs/heads/") && reachable !== undefined)
      targetHistory.set(ref, reachable);
  }
  const defaultTarget =
    target.refs.find((ref) => ref.name === `refs/heads/${info.defaultBranch}`)
      ?.hash ?? ZERO;
  // A push can arrive after a newer one. Only where a branch still is what this
  // push left does it say where that branch stands now.
  const standing = new Map(repoRefs.map((ref) => [ref.name, ref.hash]));
  const current = fact.updates.filter(
    (update) => (standing.get(update.ref) ?? ZERO) === update.after,
  );
  const late: { update: GitRefUpdate; madeBefore: number }[] = [];
  for (const update of fact.updates) {
    const madeBefore = await overtaken(bonsai, repo, update, standing);
    if (madeBefore !== null) late.push({ update, madeBefore });
  }
  const beforeCopies = new Set(
    bonsai.state.changeIndex(canonical).map(changeCopyKey),
  );
  // Nothing waits between this question and the end of the transaction.
  if (bonsai.state.newestPush(canonical) !== newestPush) return false;
  bonsai.state.transition(key, digest, recordedResult, () => {
    // The refs as Git had them when this frame read them. Where a push that began
    // later has announced newer ones this does nothing: that push, or the next
    // reader, publishes, and until then the copy counts as being updated.
    bonsai.state.publishRepositoryRefs(
      repo,
      refsRevision,
      repoRefs.find(
        (ref) => ref.name === `refs/heads/${repoInfo.defaultBranch}`,
      )?.hash ?? null,
      {
        defaultBranch: repoInfo.defaultBranch,
        refs: repoRefs.filter((ref) => ref.name !== "HEAD"),
        cloneUrl,
        empty: repoRefs.length === 0,
      },
    );
    const seen = bonsai.state.origins(commits.map((commit) => commit.hash));
    bonsai.state.seeActor(actor.name, actor.kind);
    const newCommits = [
      ...new Map(
        commits
          .filter((commit) => !seen.has(commit.hash))
          .map((commit) => [commit.hash, commit]),
      ).values(),
    ];
    const record = (at: number, updates: readonly GitRefUpdate[]) => {
      const hashes = new Set(
        updates.flatMap(({ ref }) => commitsByRef.get(ref) ?? []),
      );
      const paths = new Set(
        updates.flatMap(({ ref }) => pathsByRef.get(ref) ?? []),
      );
      return bonsai.state.record({
        at,
        type: "push",
        repo,
        actor: actor.name,
        data: {
          updates: [...updates],
          commits: newCommits.filter(({ hash }) => hashes.has(hash)),
          paths: [...paths].slice(0, 200),
        },
      });
    };
    // Activity shows a late push where it was made. It is not announced: a
    // workflow would run on old code as if it were the newest.
    for (const { update, madeBefore } of late) record(madeBefore - 1, [update]);
    const lateUpdates = new Set(late.map(({ update }) => update));
    const announced = fact.updates.filter((update) => !lateUpdates.has(update));
    const events =
      announced.length === 0
        ? []
        : activityEvents(bonsai, record(Date.now(), announced), cloneUrl);
    events.push(
      ...reconcilePush(bonsai, {
        repo,
        canonical,
        actor,
        updates: current,
        newCommits,
        commitsByRef,
        cloneUrls,
        targetHistory,
        defaultBranch: info.defaultBranch,
        defaultTarget,
      }),
    );
    bonsai.state.announcedBy(key, events);
    return { result: true, events };
  });
  const changed = bonsai.state
    .changeIndex(canonical)
    .filter((row) => !beforeCopies.has(changeCopyKey(row)))
    .map((row) => row.number);
  for (const row of bonsai.state.changesByNumber(canonical, changed)) {
    try {
      await refreshChangeCopy(bonsai, row);
    } catch (error) {
      if (!(error instanceof ReadCopyBudgetExceeded)) throw error;
      bonsai.state.changeCopies.stale(changeCopyKey(row));
    }
  }
  if (!bonsai.state.repositoryRefStatus(repo).pending) {
    try {
      await refreshGraphCommitCopies(bonsai, repo);
      for (const request of filesCopyRequests(bonsai, repo)) {
        try {
          await refreshFilesCopy(bonsai, request);
        } catch (error) {
          if (!(
            error instanceof AppMethodRefusal && error.code === "not_found"
          ))
            throw error;
        }
      }
    } catch (error) {
      if (
        !(error instanceof ReadCopyBudgetExceeded) &&
        !(error instanceof AppMethodRefusal && error.code === "unavailable")
      )
        throw error;
    }
  }
  return true;
}

/** One selected foreground key shares a single frame and resumes after exhaustion. */
export async function rebuildCopies(
  bonsai: Bonsai,
  cursor: string | null,
  only?: string,
) {
  const projects = bonsai.state
    .repos()
    .filter(
      (repo) =>
        only === undefined || repo.name === only || repo.forks.includes(only),
    );
  const repos = projects.flatMap((repo) => [repo.name, ...repo.forks]);
  const pending = repos.find(
    (repo) =>
      bonsai.state.repositoryRefStatus(repo).pending ||
      bonsai.state.repositoryCopies.read(repo).kind !== "ready",
  );
  const items = [
    ...repos.map((repo) => ({
      key: `0:repo:${repo}`,
      run: async (runtime: Bonsai, signal: AbortSignal) => {
        const detail = await refreshRepositoryCopy(runtime, repo, signal);
        for (const ref of detail.refs)
          if (ref.name.startsWith("refs/heads/"))
            await reachableCommits(runtime.store, repo, ref.hash);
        return true;
      },
    })),
    ...projects
      .flatMap((repo) => bonsai.state.changeIndex(repo.name))
      .map((row) => ({
        key: `1:change:${row.repo}:${String(row.number).padStart(10, "0")}`,
        run: async (runtime: Bonsai) => {
          await refreshChangeCopy(
            runtime,
            runtime.state.requireChange(row.repo, row.number),
          );
          return true;
        },
      })),
    ...(pending === undefined
      ? projects.flatMap((repo) =>
          graphCommitCopyKeys(bonsai, repo.name).map((key) => ({
            key: `2:graph:${key}`,
            run: (runtime: Bonsai) => rebuildGraphCommitCopy(runtime, key),
          })),
        )
      : []),
    ...repos.flatMap((repo) =>
      filesCopyRequests(bonsai, repo).map((request) => ({
        key: `3:files:${JSON.stringify(request)}`,
        run: async (runtime: Bonsai) => {
          try {
            await refreshFilesCopy(runtime, request);
          } catch (error) {
            if (!(
              error instanceof AppMethodRefusal && error.code === "not_found"
            ))
              throw error;
          }
          return true;
        },
      })),
    ),
  ].sort((a, b) => a.key.localeCompare(b.key));
  const start = pending === undefined ? cursor : `0:repo:${pending}`;
  const index =
    start === null
      ? 0
      : items.findIndex((item) => item.key.localeCompare(start) >= 0);
  const item = items[index];
  if (item === undefined) return { done: true, cursor: null };
  try {
    const complete = await readCopyFrame(bonsai.store, (store, signal) => {
      const runtime = { ...bonsai, store };
      return item.run({ ...runtime, store: projectionStore(runtime) }, signal);
    });
    if (!complete) return { done: false, cursor: item.key };
  } catch (error) {
    if (
      error instanceof ReadCopyBudgetExceeded ||
      (error instanceof AppMethodRefusal && error.code === "unavailable")
    )
      return { done: false, cursor: item.key };
    throw error;
  }
  // Re-enumerate after metadata pages so newly discovered refs enter the later phase.
  if (pending !== undefined) return { done: false, cursor: item.key };
  const next = items[index + 1];
  return { done: next === undefined, cursor: next?.key ?? null };
}
