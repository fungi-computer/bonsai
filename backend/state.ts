/**
 * Bonsai's own state in the App's SQLite: the repository registry (which repo
 * is a fork of which, and whose), activity, which actor first pushed each
 * commit, and the actors Bonsai has seen (with their palette slot). Git content
 * remains the write log. The facet also owns bounded ready screen copies and
 * immutable read objects through Agar's read-copy store.
 */
import * as z from "zod";
import { FileEdits } from "./file-edits.js";
import { READ_COPY_BYTES } from "./diff.js";
import { createReadCopies } from "@fungi.computer/agar/read-copy";
import { mayPush, keyRepositoryReach, type PolicyFacts } from "./policy.js";
import type { KeyRepositoryScope } from "@fungi.computer/puffball/app-method-runtime";
import { AppMethodRefusal } from "@fungi.computer/agar/backend-definition";
import type { EventSink } from "@fungi.computer/oyster/git";
import type {
  WatchdogSqliteOwner,
  WatchdogSqliteValue,
} from "@fungi.computer/watchdog";
import {
  activityEnvelope,
  hookEvent,
  type HookEvent,
} from "../shared/hooks.js";
import {
  activity as activitySchema,
  changeRecord,
  repoDetail,
  changeDetail,
  changeIdentityOf,
  approval,
  reviewComment,
  type ReviewComment,
  check,
  type ChangeRecord,
  type ChangeCounts,
  type Approval,
  type Check,
  type Activity,
  type Agent,
  type RepoSummary,
} from "../shared/contract.js";
import { commit as commitSchema } from "@fungi.computer/agar/roles/files";

export type WithoutId<T> = T extends unknown ? Omit<T, "id"> : never;
/** Activity before it is stored and numbered. */
export type NewActivity = WithoutId<Activity>;

/** Which actor first pushed a commit, and to which repository. */
export type CommitOrigin = Readonly<{
  hash: string;
  agent: string;
  repo: string;
}>;

export type ActorKind = "agent" | "human" | "key";

const PALETTE_SIZE = 8;
const HOUR = 3_600_000;
const actorRow = z.object({
  name: z.string(),
  color: z.string(),
  kind: z.enum(["human", "agent", "key"]),
  first_seen: z.number(),
});
const repoRow = z.object({
  name: z.string(),
  description: z.string().nullable(),
  parent: z.string().nullable(),
  owner: z.string().nullable(),
  created_at: z.number(),
});
const eventRow = z.object({
  id: z.number(),
  at: z.number(),
  type: z.string(),
  repo: z.string(),
  actor: z.string(),
  data: z.string(),
});
const receiptRow = z.object({ digest: z.string(), result: z.string() });
export const changeCopySchema = z.strictObject({
  target: changeRecord.shape.target,
  base: changeRecord.shape.head.nullable(),
  ahead: z.array(commitSchema),
  aheadHashes: z.array(changeRecord.shape.head),
  behind: z.number().int().nonnegative(),
  headAuthors: z.array(z.string()),
  detailHash: z.string().nullable(),
});
export const changeObjectsSchema = changeDetail.pick({
  commits: true,
  diff: true,
});
export function changeCopyKey(
  row: Pick<ChangeRecord, "repo" | "sourceRepo" | "head" | "target">,
): string {
  return JSON.stringify([row.repo, row.sourceRepo, row.head, row.target]);
}

function toActor(row: z.output<typeof actorRow>): Agent {
  return {
    id: row.name,
    name: row.name,
    color: row.color,
    kind: row.kind === "human" ? "human" : "agent",
    createdAt: row.first_seen,
  };
}

function toActivity(row: z.output<typeof eventRow>): Activity {
  const data: unknown = JSON.parse(row.data);
  return activitySchema.parse({
    id: row.id,
    at: row.at,
    type: row.type,
    repo: row.repo,
    actor: row.actor,
    data,
  });
}

const changeIdentity = changeRecord.pick({
  repo: true,
  number: true,
  sourceRepo: true,
  openedBy: true,
  openedKind: true,
  state: true,
  head: true,
  target: true,
  revision: true,
});
const identityColumns = `repo, number, source_repo AS sourceRepo, opened_by AS openedBy,
  opened_kind AS openedKind, state, head_sha AS head, target_sha AS target, revision`;
const changeColumns = `${identityColumns}, source_ref AS sourceRef, target_ref AS targetRef,
  title, body, created_at AS createdAt, updated_at AS updatedAt,
  conflict, lease, merged_commit AS mergedCommit, merged_by AS mergedBy, closed_by AS closedBy,
  (SELECT reason FROM merge_failures f WHERE f.repo=changes.repo AND f.number=changes.number) AS mergeFailure`;
const storedChange = changeRecord
  .extend({
    conflict: z.string().nullable(),
    lease: z.string().nullable(),
    mergeFailure: changeRecord.shape.mergeFailure.unwrap().nullable(),
  })
  .transform((row) => {
    const conflict: unknown =
      row.conflict === null ? null : JSON.parse(row.conflict);
    const lease: unknown = row.lease === null ? null : JSON.parse(row.lease);
    const { mergeFailure, ...fields } = row;
    const change = changeRecord.parse({ ...fields, conflict, lease });
    if (mergeFailure !== null) change.mergeFailure = mergeFailure;
    return change;
  });

/** Create the tables; the App's state schema version 1. */
export function ensureBonsaiTables(sql: WatchdogSqliteOwner["sql"]): void {
  // Idempotent upgrade: Overview placements have no counterpart in Activity.
  sql.exec("DROP TABLE IF EXISTS insight_layouts");
  sql.exec(`
    CREATE TABLE IF NOT EXISTS changes (
      repo TEXT NOT NULL, number INTEGER NOT NULL, source_repo TEXT NOT NULL,
      source_ref TEXT NOT NULL, target_ref TEXT NOT NULL, title TEXT NOT NULL, body TEXT NOT NULL,
      opened_by TEXT NOT NULL, opened_kind TEXT NOT NULL, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL,
      state TEXT NOT NULL CHECK(state IN ('open','merging','merged','closed')),
      head_sha TEXT NOT NULL, target_sha TEXT NOT NULL, revision INTEGER NOT NULL,
      conflict TEXT, lease TEXT, merged_commit TEXT, merged_by TEXT, closed_by TEXT,
      PRIMARY KEY(repo, number)) STRICT;
    CREATE UNIQUE INDEX IF NOT EXISTS changes_open_source ON changes(source_repo, source_ref, target_ref) WHERE state IN ('open','merging');
    CREATE INDEX IF NOT EXISTS changes_merge_member ON changes(json_extract(lease,'$.by'))
      WHERE state='merging' AND lease IS NOT NULL;
    CREATE INDEX IF NOT EXISTS changes_repo_order ON changes(repo, updated_at DESC, number DESC);
    CREATE INDEX IF NOT EXISTS changes_active_repo ON changes(repo, updated_at DESC, number DESC)
      WHERE state IN ('open','merging');
    CREATE TABLE IF NOT EXISTS approvals (
      repo TEXT NOT NULL, number INTEGER NOT NULL, head_sha TEXT NOT NULL, actor TEXT NOT NULL,
      actor_kind TEXT NOT NULL, at INTEGER NOT NULL, PRIMARY KEY(repo,number,head_sha,actor)) STRICT;
    CREATE TABLE IF NOT EXISTS checks (
      repo TEXT NOT NULL, number INTEGER NOT NULL, head_sha TEXT NOT NULL, name TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('queued','running','passed','failed')),
      reporter TEXT NOT NULL, attempt_id TEXT NOT NULL, run_url TEXT, summary TEXT, updated_at INTEGER NOT NULL,
      PRIMARY KEY(repo,number,head_sha,name)) STRICT;
    CREATE TABLE IF NOT EXISTS actors (
      name TEXT PRIMARY KEY, color TEXT NOT NULL, kind TEXT NOT NULL,
      first_seen INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS repository_ref_readiness (
      repo TEXT PRIMARY KEY, revision INTEGER NOT NULL, pending INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS repos (
      name TEXT PRIMARY KEY, description TEXT, parent TEXT, owner TEXT,
      created_at INTEGER NOT NULL) STRICT;
    CREATE INDEX IF NOT EXISTS repos_parent_created ON repos(parent,created_at);
    CREATE TABLE IF NOT EXISTS repo_deletions (
      name TEXT PRIMARY KEY) STRICT;
    CREATE TABLE IF NOT EXISTS repo_creations (
      name TEXT PRIMARY KEY, attempt TEXT NOT NULL, until INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS repo_lifetimes (
      name TEXT PRIMARY KEY, generation INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, type TEXT NOT NULL,
      repo TEXT NOT NULL, actor TEXT NOT NULL, data TEXT NOT NULL) STRICT;
    CREATE INDEX IF NOT EXISTS events_repo ON events(repo, id);
    CREATE INDEX IF NOT EXISTS events_push_time ON events(repo,at) WHERE type='push';
    CREATE TABLE IF NOT EXISTS merge_failures (repo TEXT NOT NULL, number INTEGER NOT NULL, reason TEXT NOT NULL, PRIMARY KEY(repo,number)) STRICT;
    CREATE TABLE IF NOT EXISTS receipts (
      key TEXT PRIMARY KEY, digest TEXT NOT NULL, result TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS outbox (
      event_id TEXT PRIMARY KEY, envelope TEXT NOT NULL, emitted INTEGER NOT NULL DEFAULT 0) STRICT;
    CREATE INDEX IF NOT EXISTS outbox_pending ON outbox(emitted);
    CREATE TABLE IF NOT EXISTS push_events (
      event_id TEXT PRIMARY KEY, push TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS commits (
      hash TEXT NOT NULL, repo TEXT NOT NULL, agent TEXT NOT NULL, at INTEGER NOT NULL,
      PRIMARY KEY (hash, repo)) STRICT;
    CREATE INDEX IF NOT EXISTS commits_hash ON commits(hash);
  `);
  migrateReviewComments(sql);
  const columns = sql
    .exec("PRAGMA table_info(repos)")
    .toArray()
    .map((row) => z.object({ name: z.string() }).parse(row).name);
  if (!columns.includes("owner_kind"))
    sql.exec("ALTER TABLE repos ADD COLUMN owner_kind TEXT");
}

/** Additive migration for existing schema-1 installations; preserves all review history. */
function migrateReviewComments(sql: WatchdogSqliteOwner["sql"]): void {
  sql.exec(`CREATE TABLE IF NOT EXISTS review_comments (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    repo TEXT NOT NULL, number INTEGER NOT NULL, head TEXT NOT NULL,
    actor TEXT NOT NULL, actor_kind TEXT NOT NULL, body TEXT NOT NULL,
    path TEXT, line INTEGER, side TEXT, reply_to INTEGER, resolved_by TEXT, at INTEGER NOT NULL
  ) STRICT;
  CREATE INDEX IF NOT EXISTS review_comments_change ON review_comments(repo, number, id);`);
}
const commentColumns =
  "id, head, actor, actor_kind AS actorKind, body, path, line, side, reply_to AS replyTo, resolved_by AS resolvedBy, at";

export class BonsaiState {
  /** Shared SQLite owner for Bonsai's actor-lane background jobs and file rows. */
  readonly backgroundOwner: WatchdogSqliteOwner;
  readonly fileEdits;
  readonly copies;
  readonly repositoryCopies;
  readonly changeCopies;
  constructor(
    private readonly sql: WatchdogSqliteOwner["sql"],
    private readonly commit: <T>(body: () => T) => T,
    private readonly keyScope?: KeyRepositoryScope,
  ) {
    this.backgroundOwner = { sql, transactionSync: commit };
    this.fileEdits = new FileEdits(this.backgroundOwner);
    this.copies = createReadCopies(sql, {
      version: 2,
      maxRows: 10_000,
      maxValueBytes: READ_COPY_BYTES,
      maxBlobBytes: READ_COPY_BYTES,
      maxBlobTotalBytes: 32 * 1024 * 1024,
    });
    this.repositoryCopies = this.copies.open(
      "bonsai-repository",
      repoDetail.omit({ repo: true }),
    );
    this.changeCopies = this.copies.open("bonsai-change", changeCopySchema);
  }

  /** Request-local view over the same store; never rewrites another caller's scope. */
  forKey(scope: KeyRepositoryScope): BonsaiState {
    return new BonsaiState(this.sql, this.commit, scope);
  }

  /** Fork naming can inspect occupied names without exposing their records. */
  forkNameAvailableTo(
    name: string,
    actor: { name: string; kind: ActorKind },
  ): boolean {
    const row = this.rows(
      z.object({
        owner: z.string().nullable(),
        ownerKind: z.string().nullable(),
      }),
      "SELECT owner, owner_kind AS ownerKind FROM repos WHERE name = ?",
      name,
    )[0];
    return (
      row === undefined ||
      (row.owner === actor.name &&
        (this.keyScope === undefined || row.ownerKind === "key"))
    );
  }

  /** Saved ownership, independent of names and display actor rows. */
  keyMayReach(scope: KeyRepositoryScope, name: string): boolean {
    const row =
      this.rows(
        z.object({
          name: z.string(),
          parent: z.string().nullable(),
          owner: z.string().nullable(),
          ownerKind: z.string().nullable(),
        }),
        "SELECT name, parent, owner, owner_kind AS ownerKind FROM repos WHERE name = ?",
        name,
      )[0] ?? null;
    return keyRepositoryReach(scope, row);
  }

  private visibleRepository(name: string): boolean {
    return this.keyScope === undefined || this.keyMayReach(this.keyScope, name);
  }

  private visibleChange(
    row: Pick<ChangeRecord, "repo" | "sourceRepo" | "openedBy" | "openedKind">,
    visible = (name: string) => this.visibleRepository(name),
  ): boolean {
    return (
      this.keyScope === undefined ||
      (row.openedKind === "key" &&
        row.openedBy === this.keyScope.keyId &&
        visible(row.repo) &&
        visible(row.sourceRepo))
    );
  }

  /** Refuse before reading Git or saved content. A missing ID is refused in the
   * same words as another actor's, so a key cannot learn which IDs exist. */
  assertKeyChange(
    repo: string,
    number: number,
    effect: "read" | "write" | "external" = "read",
  ): void {
    if (this.keyScope === undefined) return;
    const row = this.rows(
      changeRecord.pick({
        repo: true,
        sourceRepo: true,
        openedBy: true,
        openedKind: true,
      }),
      "SELECT repo, source_repo AS sourceRepo, opened_by AS openedBy, opened_kind AS openedKind FROM changes WHERE repo = ? AND number = ?",
      repo,
      number,
    )[0];
    if (row === undefined || !this.visibleChange(row))
      throw new AppMethodRefusal(
        "forbidden",
        `This key can only ${effect === "read" ? "open" : "edit"} changes it made.`,
      );
  }

  repositoryRefStatus(repo: string) {
    const row = this.rows(
      z.object({
        revision: z.number().int().nonnegative(),
        pending: z.number().int(),
      }),
      "SELECT revision, pending FROM repository_ref_readiness WHERE repo = ?",
      repo,
    )[0];
    return { revision: row?.revision ?? 0, pending: row?.pending === 1 };
  }

  /** Begin a ref refresh, or invalidate within a push publication transaction. */
  invalidateRepositoryRefs(repo: string): number {
    this.sql.exec(
      "INSERT INTO repository_ref_readiness(repo, revision, pending) VALUES(?,1,1) ON CONFLICT(repo) DO UPDATE SET revision=revision+1,pending=1",
      repo,
    );
    return this.repositoryRefStatus(repo).revision;
  }

  /** Publish refs and clear only the invalidation this refresh observed. */
  publishRepositoryRefs(
    repo: string,
    revision: number,
    head: string | null,
    value: Omit<z.output<typeof repoDetail>, "repo">,
  ) {
    return this.commit(() => {
      if (this.repositoryRefStatus(repo).revision !== revision) return false;
      this.repositoryCopies.write(repo, head, value);
      this.sql.exec(
        "UPDATE repository_ref_readiness SET pending=0 WHERE repo=? AND revision=?",
        repo,
        revision,
      );
      return true;
    });
  }

  private rows<R>(
    schema: z.ZodType<R>,
    statement: string,
    ...bindings: WatchdogSqliteValue[]
  ): R[] {
    return this.sql
      .exec(statement, ...bindings)
      .toArray()
      .map((row) => schema.parse(row));
  }

  /** Remember an actor; the first sighting assigns its palette slot. */
  seeActor(name: string, kind: ActorKind): void {
    const count = z
      .object({ n: z.number() })
      .parse(
        this.rows(
          z.object({ n: z.number() }),
          "SELECT COUNT(*) AS n FROM actors",
        )[0],
      ).n;
    this.sql.exec(
      "INSERT OR IGNORE INTO actors (name, color, kind, first_seen) VALUES (?, ?, ?, ?)",
      name,
      `c${String(count % PALETTE_SIZE)}`,
      kind,
      Date.now(),
    );
  }

  actors(): Agent[] {
    return this.rows(
      actorRow,
      "SELECT name, color, kind, first_seen FROM actors ORDER BY first_seen",
    )
      .filter(
        (row) =>
          this.keyScope === undefined ||
          (row.name === this.keyScope.keyId && row.kind === "key"),
      )
      .map(toActor);
  }

  registerRepo(input: {
    name: string;
    description: string | null;
    parent: string | null;
    owner: string | null;
    ownerKind?: ActorKind;
  }): void {
    this.commit(() => {
      const present =
        this.rows(
          z.object({ name: z.string() }),
          "SELECT name FROM repos WHERE name = ?",
          input.name,
        ).length > 0;
      if (!present)
        this.sql.exec(
          "INSERT INTO repo_lifetimes(name, generation) VALUES (?,1) ON CONFLICT(name) DO UPDATE SET generation=generation+1",
          input.name,
        );
      this.sql.exec("DELETE FROM repo_creations WHERE name = ?", input.name);
      this.sql.exec(
        "INSERT OR IGNORE INTO repos (name, description, parent, owner, created_at, owner_kind) VALUES (?, ?, ?, ?, ?, ?)",
        input.name,
        input.description,
        input.parent,
        input.owner,
        Date.now(),
        input.ownerKind ?? null,
      );
    });
  }

  /** Stable across pushes; advances only when an absent name is registered again. */
  repositoryGeneration(name: string): number {
    return (
      this.rows(
        z.object({ generation: z.number().int().nonnegative() }),
        "SELECT generation FROM repo_lifetimes WHERE name = ?",
        name,
      )[0]?.generation ?? 0
    );
  }

  /** The creation that holds a name; `live` ends by itself when its call must be over. */
  repoCreation(name: string): Readonly<{ live: boolean }> | null {
    const [row] = this.rows(
      z.object({ until: z.number() }),
      "SELECT until FROM repo_creations WHERE name = ?",
      name,
    );
    return row === undefined ? null : { live: Date.now() < row.until };
  }

  /** Hold a name for one attempt; one that broke off gives way after its time. */
  beginRepoCreation(name: string, attempt: string, until: number): void {
    this.commit(() => {
      this.assertRepoAvailable(name);
      this.sql.exec(
        "INSERT INTO repo_creations (name, attempt, until) VALUES (?, ?, ?) ON CONFLICT(name) DO UPDATE SET attempt = excluded.attempt, until = excluded.until",
        name,
        attempt,
        until,
      );
    });
  }

  /** Let the name go; false when another attempt has taken it over. */
  endRepoCreation(name: string, attempt: string): boolean {
    return (
      this.rows(
        z.object({ name: z.string() }),
        "DELETE FROM repo_creations WHERE name = ? AND attempt = ? RETURNING name",
        name,
        attempt,
      ).length > 0
    );
  }

  /** Pending provider cleanup and a running creation reserve the name; old publications cannot reuse it. */
  assertRepoAvailable(name: string, revision?: number): void {
    if (this.repoCreation(name)?.live === true)
      throw new AppMethodRefusal(
        "conflict",
        `The project ${name} is being created right now. Try again in a moment.`,
      );
    const pending =
      this.rows(
        z.object({ name: z.string() }),
        "SELECT name FROM repo_deletions WHERE name = ?",
        name,
      ).length > 0;
    if (
      pending ||
      (revision !== undefined &&
        this.repositoryRefStatus(name).revision !== revision)
    )
      throw new AppMethodRefusal(
        "conflict",
        "Repository changed or deletion is pending; retry after cleanup",
      );
  }

  /** Release the reserved name only after the provider confirms absence. */
  completeRepoDeletion(name: string): void {
    this.sql.exec("DELETE FROM repo_deletions WHERE name = ?", name);
  }

  /** Withdraw a repository atomically; keep its ref revision to fence old rebuilds. */
  removeRepo(name: string): void {
    this.commit(() => {
      if (
        this.rows(
          z.object({ name: z.string() }),
          "SELECT name FROM repo_deletions WHERE name = ?",
          name,
        ).length > 0
      )
        return;
      if ((this.repo(name)?.forks.length ?? 0) > 0)
        throw new AppMethodRefusal(
          "conflict",
          "Delete the repository's forks first",
        );
      this.sql.exec("INSERT INTO repo_deletions(name) VALUES (?)", name);
      this.invalidateRepositoryRefs(name);
      this.repositoryCopies.stale(name);
      this.sql.exec(
        "DELETE FROM outbox WHERE json_extract(envelope, '$.data.repository.name') = ? OR json_extract(envelope, '$.data.repository.canonical') = ?",
        name,
        name,
      );
      this.sql.exec(
        "DELETE FROM review_comments WHERE (repo, number) IN (SELECT repo, number FROM changes WHERE repo = ? OR source_repo = ?)",
        name,
        name,
      );
      this.sql.exec(
        "DELETE FROM approvals WHERE (repo, number) IN (SELECT repo, number FROM changes WHERE repo = ? OR source_repo = ?)",
        name,
        name,
      );
      this.sql.exec(
        "DELETE FROM checks WHERE (repo, number) IN (SELECT repo, number FROM changes WHERE repo = ? OR source_repo = ?)",
        name,
        name,
      );
      this.sql.exec(
        "DELETE FROM changes WHERE repo = ? OR source_repo = ?",
        name,
        name,
      );
      this.sql.exec(
        "DELETE FROM events WHERE repo = ? OR json_extract(data, '$.fork') = ? OR json_extract(data, '$.change.sourceRepo') = ?",
        name,
        name,
        name,
      );
      this.sql.exec("DELETE FROM commits WHERE repo = ?", name);
      this.sql.exec("DELETE FROM repos WHERE name = ?", name);
    });
  }

  private summaries(name?: string): RepoSummary[] {
    const scope = this.keyScope;
    const rows = this.rows(
      repoRow.extend({ ownerKind: z.string().nullable() }),
      `SELECT name, description, parent, owner, owner_kind AS ownerKind, created_at FROM repos
        ${name === undefined ? "" : "WHERE name = ? OR parent = ?"} ORDER BY created_at, rowid`,
      ...(name === undefined ? [] : [name, name]),
    ).filter((row) => scope === undefined || keyRepositoryReach(scope, row));
    const summaries = new Map<string, RepoSummary>();
    for (const row of rows) {
      if (name === undefined ? row.parent !== null : row.name !== name)
        continue;
      summaries.set(row.name, {
        name: row.name,
        description: row.description,
        parent: row.parent,
        owner: row.owner,
        createdAt: row.created_at,
        lastPushAt: null,
        forks: [],
        openChanges: 0,
        activity: Array.from({ length: 24 }, () => 0),
      });
    }
    if (!summaries.size) return [];
    const families = new Map(summaries);
    for (const row of rows) {
      if (row.parent === null) continue;
      const parent = summaries.get(row.parent);
      if (parent === undefined) continue;
      parent.forks.push(row.name);
      families.set(row.name, parent);
    }

    // One indexed last-push lookup per visible family member, including those
    // whose newest push falls outside the activity window.
    const members = JSON.stringify([...families.keys()]);
    const since = Date.now() - 24 * HOUR;
    for (const { repo, at } of this.rows(
      z.object({ repo: z.string(), at: z.number().nullable() }),
      `SELECT value AS repo, (SELECT MAX(at) FROM events
        WHERE type='push' AND repo=json_each.value) AS at FROM json_each(?)`,
      members,
    )) {
      const summary = families.get(repo);
      if (
        summary &&
        at !== null &&
        (summary.lastPushAt === null || at > summary.lastPushAt)
      )
        summary.lastPushAt = at;
    }
    for (const { repo, bucket, n } of this.rows(
      z.object({ repo: z.string(), bucket: z.number(), n: z.number() }),
      `SELECT repo, MIN(23, CAST((at - ?) / ? AS INTEGER)) AS bucket, COUNT(*) AS n FROM events
       WHERE type='push' AND repo IN (SELECT value FROM json_each(?)) AND at>=?
       GROUP BY repo,bucket`,
      since,
      HOUR,
      members,
      since,
    )) {
      const summary = families.get(repo);
      if (summary)
        summary.activity[bucket] = (summary.activity[bucket] ?? 0) + n;
    }

    // A same-repository proposal contributes once, a fork proposal to both ends.
    const visible =
      scope === undefined
        ? ""
        : `AND opened_kind = 'key' AND opened_by = ?
      AND EXISTS (SELECT 1 FROM repos s WHERE s.name = changes.source_repo
        AND (s.name = changes.repo OR (s.parent = changes.repo AND s.owner = ? AND s.owner_kind = 'key')))`;
    const keys = scope === undefined ? [] : [scope.keyId, scope.keyId];
    for (const { repo, n } of this.rows(
      z.object({ repo: z.string(), n: z.number() }),
      `WITH requested AS (SELECT value FROM json_each(?))
       SELECT repo,COUNT(*) AS n FROM changes INDEXED BY changes_active_repo
       WHERE state IN ('open','merging')
         AND repo IN requested ${visible} GROUP BY repo
       UNION ALL
       SELECT source_repo,COUNT(*) AS n FROM changes INDEXED BY changes_open_source
       WHERE state IN ('open','merging')
         AND source_repo IN requested AND source_repo <> repo ${visible} GROUP BY source_repo`,
      JSON.stringify([...summaries.keys()]),
      ...keys,
      ...keys,
    )) {
      const summary = summaries.get(repo);
      if (summary) summary.openChanges += n;
    }
    return [...summaries.values()];
  }

  repos(): RepoSummary[] {
    return this.summaries();
  }

  /** Saved canonical picker facts without summary, family or provider fan-out. */
  repositoryOptions(): Pick<RepoSummary, "name" | "description">[] {
    return this.rows(
      repoRow.pick({ name: true, description: true }),
      "SELECT name, description FROM repos WHERE parent IS NULL ORDER BY name",
    ).filter((row) => this.visibleRepository(row.name));
  }

  repo(name: string): RepoSummary | null {
    return this.summaries(name)[0] ?? null;
  }

  /** The canonical repository a repository belongs to. */
  canonicalOf(repo: string): string {
    const row = this.rows(
      z.object({ parent: z.string().nullable() }),
      "SELECT parent FROM repos WHERE name = ?",
      repo,
    )[0];
    return row?.parent ?? repo;
  }

  change(repo: string, number: number): ChangeRecord | null {
    this.assertKeyChange(repo, number);
    return (
      this.rows(
        storedChange,
        `SELECT ${changeColumns} FROM changes WHERE repo = ? AND number = ?`,
        repo,
        number,
      )[0] ?? null
    );
  }

  /** Terminal job projection can release only the lease belonging to that job. */
  failMergeLease(
    repo: string,
    number: number,
    leaseId: string,
    reason: NonNullable<ChangeRecord["mergeFailure"]>,
  ): boolean {
    return this.commit(() => {
      const row = this.change(repo, number);
      if (row?.lease?.id !== leaseId) return false;
      this.reviseChange(
        {
          ...row,
          state: row.state === "closed" ? "closed" : "open",
          lease: null,
          mergeFailure: reason,
          updatedAt: Date.now(),
        },
        row.revision,
      );
      return true;
    });
  }

  /** Count saved states without loading Change details or rebuilding Git copies. */
  changeCounts(repo: string): ChangeCounts {
    const groups = this.rows(
      changeRecord
        .pick({
          repo: true,
          sourceRepo: true,
          openedBy: true,
          openedKind: true,
          state: true,
        })
        .extend({ count: z.number().int().nonnegative() }),
      `SELECT repo, source_repo AS sourceRepo, opened_by AS openedBy,
        opened_kind AS openedKind, state, COUNT(*) AS count
       FROM changes WHERE repo = ?
       GROUP BY repo, source_repo, opened_by, opened_kind, state`,
      repo,
    );
    const counts = { open: 0, merging: 0, merged: 0, closed: 0 };
    for (const group of groups)
      if (this.visibleChange(group)) counts[group.state] += group.count;
    return counts;
  }

  /** syncBackground admits only member calls. Lease.by stores the member ID. */
  hasPendingMerge(memberId: string): boolean {
    return (
      this.rows(
        z.object({ number: z.number() }),
        `SELECT number FROM changes WHERE state='merging' AND lease IS NOT NULL
       AND json_extract(lease,'$.by')=? LIMIT 1`,
        memberId,
      ).length !== 0
    );
  }

  private listing<
    T extends Pick<
      ChangeRecord,
      "repo" | "sourceRepo" | "openedBy" | "openedKind"
    >,
  >(
    schema: z.ZodType<T>,
    columns: string,
    repo: string | null,
    state?: ChangeRecord["state"],
  ): T[] {
    const conditions: string[] = [];
    const values: string[] = [];
    if (repo !== null) {
      conditions.push("repo = ?");
      values.push(repo);
    }
    if (state === "open") conditions.push("state IN ('open','merging')");
    else if (state !== undefined) {
      conditions.push("state = ?");
      values.push(state);
    }
    if (this.keyScope !== undefined) {
      conditions.push("opened_kind='key' AND opened_by=?");
      values.push(this.keyScope.keyId);
    }
    const where = conditions.length ? "WHERE " + conditions.join(" AND ") : "";
    const rows = this.rows(
      schema,
      `SELECT ${columns} FROM changes ${where} ORDER BY updated_at DESC, number DESC`,
      ...values,
    );
    if (this.keyScope === undefined) return rows;
    const reach = new Map<string, boolean>();
    const visible = (name: string) => {
      const saved = reach.get(name);
      if (saved !== undefined) return saved;
      const allowed = this.visibleRepository(name);
      reach.set(name, allowed);
      return allowed;
    };
    return rows.filter((row) => this.visibleChange(row, visible));
  }

  /** Cursor hashes and copy rebuilds need identities, never bodies or leases. */
  changeIndex(repo: string | null, state?: ChangeRecord["state"]) {
    return this.listing(changeIdentity, identityColumns, repo, state);
  }

  openChange(
    repo: string,
    sourceRepo: string,
    sourceRef: string,
    targetRef: string,
  ): ChangeRecord | undefined {
    const row = this.rows(
      storedChange,
      `SELECT ${changeColumns} FROM changes
      WHERE state IN ('open','merging') AND repo=? AND source_repo=? AND source_ref=? AND target_ref=?`,
      repo,
      sourceRepo,
      sourceRef,
      targetRef,
    )[0];
    return row && this.visibleChange(row) ? row : undefined;
  }

  changesByNumber(repo: string, numbers: readonly number[]): ChangeRecord[] {
    if (numbers.length === 0) return [];
    // Drive the join from the selected numbers. Starting from the ordered
    // repository index would walk settled history to find a short page.
    return this.rows(
      storedChange,
      `SELECT ${changeColumns} FROM json_each(?) selected CROSS JOIN changes
      WHERE repo=? AND number=selected.value
      ORDER BY updated_at DESC,number DESC`,
      JSON.stringify(numbers),
      repo,
    ).filter((row) => this.visibleChange(row));
  }

  changes(repo: string | null, state?: ChangeRecord["state"]): ChangeRecord[] {
    return this.listing(storedChange, changeColumns, repo, state);
  }

  insertChange(input: Omit<ChangeRecord, "number" | "revision">): ChangeRecord {
    const latest = this.rows(
      z.object({ number: z.number() }),
      "SELECT COALESCE(MAX(number),0) AS number FROM changes WHERE repo = ?",
      input.repo,
    )[0];
    if (latest === undefined)
      throw new Error("Missing Change number allocation");
    const row = changeRecord.parse({
      ...input,
      number: latest.number + 1,
      revision: 0,
    });
    this.sql.exec(
      `INSERT INTO changes (repo, number, source_repo, source_ref, target_ref, title, body, opened_by, opened_kind, created_at, updated_at, state, head_sha, target_sha, revision, conflict, lease, merged_commit, merged_by, closed_by) VALUES (${Array.from({ length: 20 }, () => "?").join(",")})`,
      row.repo,
      row.number,
      row.sourceRepo,
      row.sourceRef,
      row.targetRef,
      row.title,
      row.body,
      row.openedBy,
      row.openedKind,
      row.createdAt,
      row.updatedAt,
      row.state,
      row.head,
      row.target,
      row.revision,
      row.conflict === null ? null : JSON.stringify(row.conflict),
      row.lease === null ? null : JSON.stringify(row.lease),
      row.mergedCommit,
      row.mergedBy,
      row.closedBy,
    );
    this.sql.exec(
      "DELETE FROM merge_failures WHERE repo=? AND number=?",
      row.repo,
      row.number,
    );
    return row;
  }

  reviseChange(next: ChangeRecord, expectedRevision: number): ChangeRecord {
    const row = changeRecord.parse({ ...next, revision: expectedRevision + 1 });
    const changed = this.rows(
      z.object({ number: z.number() }),
      `UPDATE changes SET head_sha = ?, target_sha = ?, state = ?, conflict = ?, lease = ?, merged_commit = ?, merged_by = ?, closed_by = ?, updated_at = ?, revision = ? WHERE repo = ? AND number = ? AND revision = ? RETURNING number`,
      row.head,
      row.target,
      row.state,
      row.conflict === null ? null : JSON.stringify(row.conflict),
      row.lease === null ? null : JSON.stringify(row.lease),
      row.mergedCommit,
      row.mergedBy,
      row.closedBy,
      row.updatedAt,
      row.revision,
      row.repo,
      row.number,
      expectedRevision,
    );
    if (changed.length !== 1) throw new Error("Change revision moved");
    if (row.mergeFailure === undefined)
      this.sql.exec(
        "DELETE FROM merge_failures WHERE repo=? AND number=?",
        row.repo,
        row.number,
      );
    else
      this.sql.exec(
        "INSERT INTO merge_failures(repo,number,reason) VALUES(?,?,?) ON CONFLICT(repo,number) DO UPDATE SET reason=excluded.reason",
        row.repo,
        row.number,
        row.mergeFailure,
      );
    return row;
  }

  comments(
    repo: string,
    number: number,
    after = 0,
    limit = 100,
  ): ReviewComment[] {
    this.requireChange(repo, number);
    return this.rows(
      reviewComment,
      `SELECT ${commentColumns} FROM review_comments WHERE repo = ? AND number = ? AND id > ? ORDER BY id LIMIT ?`,
      repo,
      number,
      after,
      limit,
    );
  }

  requireComment(repo: string, number: number, id: number): ReviewComment {
    this.requireChange(repo, number);
    const row = this.rows(
      reviewComment,
      `SELECT ${commentColumns} FROM review_comments WHERE repo = ? AND number = ? AND id = ?`,
      repo,
      number,
      id,
    )[0];
    if (row === undefined)
      throw new AppMethodRefusal("not_found", "No comment on this Change");
    return row;
  }

  addComment(
    repo: string,
    number: number,
    row: Omit<ReviewComment, "id">,
  ): ReviewComment {
    this.requireChange(repo, number);
    const inserted = this.rows(
      reviewComment,
      `INSERT INTO review_comments(repo,number,head,actor,actor_kind,body,path,line,side,reply_to,resolved_by,at)
       VALUES (?,?,?,?,?,?,?,?,?,?,?,?) RETURNING ${commentColumns}`,
      repo,
      number,
      row.head,
      row.actor,
      row.actorKind,
      row.body,
      row.path,
      row.line,
      row.side,
      row.replyTo,
      row.resolvedBy,
      row.at,
    )[0];
    if (inserted === undefined)
      throw new Error("Comment insert returned no row");
    return inserted;
  }

  resolveComment(
    repo: string,
    number: number,
    id: number,
    actor: string,
  ): ReviewComment {
    this.requireComment(repo, number, id);
    this.sql.exec(
      "UPDATE review_comments SET resolved_by = ? WHERE repo = ? AND number = ? AND id = ?",
      actor,
      repo,
      number,
      id,
    );
    return this.requireComment(repo, number, id);
  }

  approvals(repo: string, number: number): Approval[] {
    return this.rows(
      approval,
      "SELECT actor, actor_kind AS kind, head_sha AS head, at FROM approvals WHERE repo = ? AND number = ? ORDER BY at",
      repo,
      number,
    );
  }

  approve(repo: string, number: number, raw: Approval): void {
    const row = approval.parse(raw);
    this.sql.exec(
      "INSERT INTO approvals (repo,number,head_sha,actor,actor_kind,at) VALUES (?,?,?,?,?,?) ON CONFLICT(repo,number,head_sha,actor) DO UPDATE SET actor_kind=excluded.actor_kind,at=excluded.at",
      repo,
      number,
      row.head,
      row.actor,
      row.kind,
      row.at,
    );
  }

  checks(repo: string, number: number): Check[] {
    return this.rows(
      check,
      "SELECT head_sha AS head, name, status, reporter, attempt_id AS attemptId, run_url AS runUrl, summary, updated_at AS updatedAt FROM checks WHERE repo = ? AND number = ? ORDER BY name",
      repo,
      number,
    );
  }

  reportCheck(repo: string, number: number, raw: Check): void {
    const row = check.parse(raw);
    this.sql.exec(
      "INSERT INTO checks (repo,number,head_sha,name,status,reporter,attempt_id,run_url,summary,updated_at) VALUES (?,?,?,?,?,?,?,?,?,?) ON CONFLICT(repo,number,head_sha,name) DO UPDATE SET status=excluded.status,reporter=excluded.reporter,attempt_id=excluded.attempt_id,run_url=excluded.run_url,summary=excluded.summary,updated_at=excluded.updated_at",
      repo,
      number,
      row.head,
      row.name,
      row.status,
      row.reporter,
      row.attemptId,
      row.runUrl,
      row.summary,
      row.updatedAt,
    );
  }

  requireChange(repo: string, number: number): ChangeRecord {
    const row = this.change(repo, number);
    if (row === null)
      throw new AppMethodRefusal(
        "not_found",
        `No Change ${repo}#${String(number)}`,
      );
    return row;
  }

  changeEvent(
    row: ChangeRecord,
    actor: string,
    type:
      | "change.opened"
      | "change.updated"
      | "change.approved"
      | "change.commented"
      | "change.comment_resolved"
      | "change.changes_requested"
      | "change.checks_requested"
      | "change.checked"
      | "change.closed",
    cloneUrl: string,
    details: Readonly<{
      commentId?: number;
      before?: string;
      after?: string;
      name?: string;
      status?: "queued" | "running" | "passed" | "failed";
      names?: string[];
    }> = {},
  ): HookEvent {
    const stored = this.record(
      activitySchema.parse({
        id: 0,
        at: row.updatedAt,
        type,
        repo: row.repo,
        actor,
        data: { change: changeIdentityOf(row), ...details },
      }),
    );
    return activityEnvelope(stored, {
      name: row.sourceRepo,
      canonical: row.repo,
      cloneUrl,
    });
  }

  reviewFacts(
    actor: PolicyFacts["actor"],
    row: ChangeRecord,
    head: string,
    headAuthors: readonly string[],
  ): PolicyFacts {
    const source = this.repo(row.sourceRepo);
    return {
      actor,
      change: row,
      head,
      headAuthors,
      approvals: this.approvals(row.repo, row.number),
      checks: this.checks(row.repo, row.number),
      isMaintainer: actor.kind === "human",
      mayPush: mayPush(actor, source),
      sourceOwner: source?.owner ?? null,
      soleMember: actor.kind === "human" && actor.soleMember === true,
    };
  }

  /** Read a committed result and refuse a replay key with different input. */
  receipt<R>(
    key: string,
    digest: string,
    schema: z.ZodType<R>,
  ): Readonly<{ result: R }> | null {
    const row = this.rows(
      receiptRow,
      "SELECT digest, result FROM receipts WHERE key = ?",
      key,
    )[0];
    if (row === undefined) return null;
    if (row.digest !== digest)
      throw new Error("Receipt key reused with different contents");
    return { result: schema.parse(JSON.parse(row.result)) };
  }

  /** Commit domain changes, the replay result and every event atomically. */
  transition<R>(
    key: string,
    digest: string,
    schema: z.ZodType<R>,
    build: () => Readonly<{ result: R; events: readonly HookEvent[] }>,
  ): R {
    return this.commit(() => {
      const recorded = this.receipt(key, digest, schema);
      if (recorded !== null) return recorded.result;
      const built = build();
      const result = schema.parse(built.result);
      this.sql.exec(
        "INSERT INTO receipts (key, digest, result) VALUES (?, ?, ?)",
        key,
        digest,
        JSON.stringify(result),
      );
      for (const raw of built.events) {
        const event = hookEvent.parse(raw);
        this.sql.exec(
          "INSERT INTO outbox (event_id, envelope) VALUES (?, ?)",
          event.data.eventId,
          JSON.stringify(event),
        );
      }
      return result;
    });
  }

  /** Resolve an opaque attempt identity against an actual committed envelope. */
  event(eventId: string): HookEvent | null {
    const row = this.rows(
      z.object({ envelope: z.string() }),
      "SELECT envelope FROM outbox WHERE event_id = ?",
      eventId,
    )[0];
    return row === undefined ? null : hookEvent.parse(JSON.parse(row.envelope));
  }

  /** Which push made these events; the host knows them by the push that sends them. */
  announcedBy(push: string, events: readonly HookEvent[]): void {
    for (const event of events)
      this.sql.exec(
        "INSERT INTO push_events (event_id, push) VALUES (?, ?)",
        event.data.eventId,
        push,
      );
  }

  /**
   * A delivery page, not a bound on how many envelopes a transition accepts.
   * A call that runs beside others names its push, or null for none, and leaves
   * another push's events alone: that one may be sending them.
   */
  pendingEvents(beside?: Readonly<{ push: string | null }>): HookEvent[] {
    const envelope = z.object({ envelope: z.string() });
    const page =
      beside === undefined
        ? this.rows(
            envelope,
            "SELECT envelope FROM outbox WHERE emitted = 0 ORDER BY rowid LIMIT 32",
          )
        : this.rows(
            envelope,
            `SELECT envelope FROM outbox LEFT JOIN push_events USING (event_id)
             WHERE emitted = 0 AND (push = ? OR push IS NULL)
             ORDER BY push IS NULL, outbox.rowid LIMIT 32`,
            beside.push,
          );
    return page.map((row) => hookEvent.parse(JSON.parse(row.envelope)));
  }

  /** Whether events this push made are still unsent. */
  owesEvents(push: string): boolean {
    return (
      this.rows(
        z.object({ event_id: z.string() }),
        "SELECT event_id FROM outbox JOIN push_events USING (event_id) WHERE emitted = 0 AND push = ? LIMIT 1",
        push,
      ).length > 0
    );
  }

  acknowledge(eventId: string): void {
    this.sql.exec("UPDATE outbox SET emitted = 1 WHERE event_id = ?", eventId);
  }

  record(event: NewActivity): Activity {
    const row = this.rows(
      z.object({ id: z.number() }),
      "INSERT INTO events (at, type, repo, actor, data) VALUES (?, ?, ?, ?, ?) RETURNING id",
      event.at,
      event.type,
      event.repo,
      event.actor,
      JSON.stringify(event.data),
    )[0];
    const stored = activitySchema.parse({
      ...event,
      id: z.object({ id: z.number() }).parse(row).id,
    });
    if (stored.type === "push")
      for (const item of stored.data.commits)
        this.sql.exec(
          "INSERT OR IGNORE INTO commits (hash, repo, agent, at) VALUES (?, ?, ?, ?)",
          item.hash,
          stored.repo,
          stored.actor,
          event.at,
        );
    return stored;
  }

  /** The last push taken in for a project, its forks included; 0 before the first. */
  newestPush(canonical: string): number {
    const [newest] = this.rows(
      z.object({ id: z.number().int().nullable() }),
      `SELECT max(id) AS id FROM events WHERE type = 'push' AND repo IN
         (SELECT name FROM repos WHERE name = ? OR parent = ?)`,
      canonical,
      canonical,
    );
    return newest?.id ?? 0;
  }

  /**
   * The newest push to a branch that is in Activity, and when the branch left
   * `left`: a push of `left` that arrives only now belongs just before that.
   */
  laterPush(repo: string, ref: string, left: string) {
    const pushes = `FROM events, json_each(events.data, '$.updates') AS moved
       WHERE events.repo = ? AND events.type = 'push'
         AND json_extract(moved.value, '$.ref') = ?`;
    const [newest] = this.rows(
      z.object({ after: z.string(), at: z.number() }),
      `SELECT json_extract(moved.value, '$.after') AS after, events.at AS at ${pushes}
       ORDER BY events.at DESC, events.id DESC LIMIT 1`,
      repo,
      ref,
    );
    if (newest === undefined) return null;
    const [next] = this.rows(
      z.object({ at: z.number() }),
      `SELECT events.at AS at ${pushes} AND json_extract(moved.value, '$.before') = ?
       ORDER BY events.at DESC, events.id DESC LIMIT 1`,
      repo,
      ref,
      left,
    );
    return { after: newest.after, leftAt: next?.at ?? newest.at };
  }

  /** Activity for a repository family (the repo and its forks), newest first. */
  events(repo: string | null, limit: number, after = 0): Activity[] {
    const page = this.eventsById(repo, limit, after);
    // A push that arrived late is stored last but belongs where it was made.
    // A page that asks what is new goes on from the ids instead.
    return after > 0
      ? page
      : page.sort((one, other) => other.at - one.at || other.id - one.id);
  }

  private eventsById(
    repo: string | null,
    limit: number,
    after: number,
  ): Activity[] {
    const bounded = Math.max(1, Math.min(200, limit));
    const scope = this.keyScope;
    const source = repo === null ? "events.repo" : "family.name";
    const repositoryAccess =
      scope === undefined
        ? ""
        : `AND EXISTS (
      SELECT 1 FROM repos r WHERE r.name = ${source}
        AND (r.parent IS NULL OR (r.owner = ? AND r.owner_kind = 'key'))
        AND (? = 'all' OR COALESCE(r.parent, r.name) IN (SELECT value FROM json_each(?))))`;
    const repositoryArgs =
      scope === undefined
        ? []
        : [
            scope.keyId,
            scope.repositories === "all" ? "all" : "selected",
            JSON.stringify(scope.repositories),
          ];
    const eventAccess =
      scope === undefined
        ? ""
        : `AND (json_type(data, '$.change') IS NULL OR EXISTS (
      SELECT 1 FROM changes c WHERE c.repo = json_extract(events.data, '$.change.repo')
        AND c.number = json_extract(events.data, '$.change.number')
        AND c.opened_kind = 'key' AND c.opened_by = ?
        AND EXISTS (SELECT 1 FROM repos s WHERE s.name = c.source_repo
          AND (s.name = c.repo OR (s.parent = c.repo AND s.owner = ? AND s.owner_kind = 'key')))))
      AND (type != 'fork' OR EXISTS (SELECT 1 FROM repos f
        WHERE f.name = json_extract(events.data, '$.fork') AND f.owner = ? AND f.owner_kind = 'key'))`;
    const eventArgs =
      scope === undefined ? [] : [scope.keyId, scope.keyId, scope.keyId];
    if (repo === null)
      return this.rows(
        eventRow,
        `SELECT * FROM events WHERE id > ? ${repositoryAccess} ${eventAccess}
         ORDER BY id DESC LIMIT ?`,
        after,
        ...repositoryArgs,
        ...eventArgs,
        bounded,
      ).map(toActivity);

    // An event below its repository's newest N visible IDs cannot be in
    // the family's newest N. Sort only those candidates, then load the page.
    return this.rows(
      eventRow,
      `WITH family(name) AS (SELECT ? UNION SELECT name FROM repos WHERE parent = ?)
       SELECT * FROM events WHERE id IN (
         SELECT candidate.id FROM family CROSS JOIN events candidate
         WHERE candidate.id IN (
           SELECT id FROM events INDEXED BY events_repo
           WHERE repo = family.name AND id > ? ${eventAccess}
           ORDER BY id DESC LIMIT ?
         ) ${repositoryAccess}
         ORDER BY candidate.id DESC LIMIT ?
       ) ORDER BY id DESC`,
      repo,
      repo,
      after,
      ...eventArgs,
      bounded,
      ...repositoryArgs,
      bounded,
    ).map(toActivity);
  }

  /** Where each commit was first pushed, for the commits Bonsai has seen. */
  origins(hashes: readonly string[]): ReadonlyMap<string, CommitOrigin> {
    const result = new Map<string, CommitOrigin>();
    for (let start = 0; start < hashes.length; start += 90) {
      const chunk = hashes.slice(start, start + 90);
      const marks = chunk.map(() => "?").join(",");
      for (const row of this.rows(
        z.object({ hash: z.string(), agent: z.string(), repo: z.string() }),
        `SELECT hash, agent, repo FROM commits WHERE hash IN (${marks}) ORDER BY at, rowid`,
        ...chunk,
      ))
        if (!result.has(row.hash) && this.visibleRepository(row.repo))
          result.set(row.hash, {
            hash: row.hash,
            agent: row.agent,
            repo: row.repo,
          });
    }
    return result;
  }
}

/** Deliver one page with stable IDs; failed delivery stays pending for the next write. */
export async function drainOutbox(
  bonsai: Readonly<{ state: BonsaiState; events: EventSink }>,
  beside?: Readonly<{ push: string | null }>,
): Promise<
  | { kind: "delivered"; delivered: number }
  | { kind: "deferred"; delivered: number; cause: unknown }
> {
  let delivered = 0;
  try {
    for (const event of bonsai.state.pendingEvents(beside)) {
      await bonsai.events.emit(
        event.type,
        {
          type: event.type,
          timestamp: event.timestamp,
          data: z.json().parse(event.data),
        },
        event.data.eventId,
      );
      bonsai.state.acknowledge(event.data.eventId);
      delivered += 1;
    }
    return { kind: "delivered", delivered };
  } catch (cause) {
    // Domain changes are already committed; preserve the failure for the delivery caller.
    return { kind: "deferred", delivered, cause };
  }
}
