/**
 * Bonsai's own state in the App's SQLite: the repository registry (which repo
 * is a fork of which, and whose), activity, which actor first pushed each
 * commit, and the actors Bonsai has seen (with their palette slot). Git content
 * remains the write log. The facet also owns bounded ready screen copies and
 * immutable read objects through Agar's read-copy store.
 */
import * as z from "zod";
import { FileEdits } from "./file-edits.js";
import { createReadCopies } from "@fungi.computer/agar/read-copy";
import {
  mayPush,
  keyRepositoryReach,
  type KeyRepositoryScope,
  type PolicyFacts,
} from "./policy.js";
import { AppMethodRefusal } from "@fungi.computer/agar/backend";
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
export function changeCopyKey(row: ChangeRecord): string {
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

const changeColumns = `repo, number, source_repo AS sourceRepo, source_ref AS sourceRef, target_ref AS targetRef,
  title, body, opened_by AS openedBy, opened_kind AS openedKind, created_at AS createdAt,
  updated_at AS updatedAt, state, head_sha AS head, target_sha AS target, revision,
  conflict, lease, merged_commit AS mergedCommit, merged_by AS mergedBy, closed_by AS closedBy`;
const storedChange = changeRecord
  .extend({ conflict: z.string().nullable(), lease: z.string().nullable() })
  .transform((row) => {
    const conflict: unknown =
      row.conflict === null ? null : JSON.parse(row.conflict);
    const lease: unknown = row.lease === null ? null : JSON.parse(row.lease);
    return changeRecord.parse({ ...row, conflict, lease });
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
    CREATE TABLE IF NOT EXISTS repo_deletions (
      name TEXT PRIMARY KEY) STRICT;
    CREATE TABLE IF NOT EXISTS repo_lifetimes (
      name TEXT PRIMARY KEY, generation INTEGER NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS events (
      id INTEGER PRIMARY KEY AUTOINCREMENT, at INTEGER NOT NULL, type TEXT NOT NULL,
      repo TEXT NOT NULL, actor TEXT NOT NULL, data TEXT NOT NULL) STRICT;
    CREATE INDEX IF NOT EXISTS events_repo ON events(repo, id);
    CREATE TABLE IF NOT EXISTS merge_failures (repo TEXT NOT NULL, number INTEGER NOT NULL, reason TEXT NOT NULL, PRIMARY KEY(repo,number)) STRICT;
    CREATE TABLE IF NOT EXISTS receipts (
      key TEXT PRIMARY KEY, digest TEXT NOT NULL, result TEXT NOT NULL) STRICT;
    CREATE TABLE IF NOT EXISTS outbox (
      event_id TEXT PRIMARY KEY, envelope TEXT NOT NULL, emitted INTEGER NOT NULL DEFAULT 0) STRICT;
    CREATE INDEX IF NOT EXISTS outbox_pending ON outbox(emitted);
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
      version: 1,
      maxRows: 10_000,
      maxValueBytes: 512_000,
      maxBlobBytes: 512_000,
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
  ): boolean {
    return (
      this.keyScope === undefined ||
      (row.openedKind === "key" &&
        row.openedBy === this.keyScope.keyId &&
        this.visibleRepository(row.repo) &&
        this.visibleRepository(row.sourceRepo))
    );
  }

  /** Refuse before reading Git or saved content, including for a nonexistent ID. */
  assertKeyChange(repo: string, number: number): void {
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
        "this change wasn't made by this key",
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

  /** A push blocks mutable readers before any provider work can fail. */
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

  /** Pending provider cleanup reserves the name; old publications cannot reuse it. */
  assertRepoAvailable(name: string, revision?: number): void {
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

  private summaries(where: string, ...args: string[]): RepoSummary[] {
    const rows = this.rows(
      repoRow,
      `SELECT name, description, parent, owner, created_at FROM repos ${where} ORDER BY created_at`,
      ...args,
    );
    const since = Date.now() - 24 * HOUR;
    return rows
      .filter((row) => this.visibleRepository(row.name))
      .map((row) => {
        const forks = this.rows(
          z.object({ name: z.string() }),
          "SELECT name FROM repos WHERE parent = ? ORDER BY created_at",
          row.name,
        )
          .map((fork) => fork.name)
          .filter((name) => this.visibleRepository(name));
        const family = [row.name, ...forks];
        const marks = family.map(() => "?").join(",");
        const pushes = this.rows(
          z.object({ at: z.number() }),
          `SELECT at FROM events WHERE type = 'push' AND repo IN (${marks}) AND at >= ?`,
          ...family,
          since,
        );
        const activity = Array.from({ length: 24 }, () => 0);
        for (const push of pushes) {
          const bucket = Math.min(23, Math.floor((push.at - since) / HOUR));
          activity[bucket] = (activity[bucket] ?? 0) + 1;
        }
        const last =
          this.rows(
            z.object({ at: z.number().nullable() }),
            `SELECT MAX(at) AS at FROM events WHERE type = 'push' AND repo IN (${marks})`,
            ...family,
          )[0]?.at ?? null;
        return {
          name: row.name,
          description: row.description,
          parent: row.parent,
          owner: row.owner,
          createdAt: row.created_at,
          lastPushAt: last,
          forks,
          openChanges:
            this.rows(
              z.object({ n: z.number() }),
              `SELECT COUNT(*) AS n FROM changes WHERE (repo = ? OR source_repo = ?) AND state IN ('open', 'merging')
                AND (? IS NULL OR (opened_kind = 'key' AND opened_by = ?
                  AND EXISTS (SELECT 1 FROM repos s WHERE s.name = changes.source_repo
                    AND (s.name = changes.repo OR (s.parent = changes.repo AND s.owner = ? AND s.owner_kind = 'key')))))`,
              row.name,
              row.name,
              this.keyScope?.keyId ?? null,
              this.keyScope?.keyId ?? null,
              this.keyScope?.keyId ?? null,
            )[0]?.n ?? 0,
          activity,
        };
      });
  }

  repos(): RepoSummary[] {
    return this.summaries("WHERE parent IS NULL");
  }

  /** Saved canonical picker facts without summary, family or provider fan-out. */
  repositoryOptions(): Pick<RepoSummary, "name" | "description">[] {
    return this.rows(
      repoRow.pick({ name: true, description: true }),
      "SELECT name, description FROM repos WHERE parent IS NULL ORDER BY name",
    ).filter((row) => this.visibleRepository(row.name));
  }

  repo(name: string): RepoSummary | null {
    return this.summaries("WHERE name = ?", name)[0] ?? null;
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
    const row =
      this.rows(
        storedChange,
        `SELECT ${changeColumns} FROM changes WHERE repo = ? AND number = ?`,
        repo,
        number,
      )[0] ?? null;
    return row === null ? null : this.mergeStatus(row);
  }

  private mergeStatus(row: ChangeRecord): ChangeRecord {
    const failure = this.rows(
      z.object({ reason: changeRecord.shape.mergeFailure.unwrap() }),
      "SELECT reason FROM merge_failures WHERE repo=? AND number=?",
      row.repo,
      row.number,
    )[0];
    return failure === undefined
      ? row
      : { ...row, mergeFailure: failure.reason };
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

  changes(repo: string | null): ChangeRecord[] {
    return this.rows(
      storedChange,
      `SELECT ${changeColumns} FROM changes WHERE (? IS NULL OR repo = ?) ORDER BY updated_at DESC, number DESC`,
      repo,
      repo,
    )
      .filter((row) => this.visibleChange(row))
      .map((row) => this.mergeStatus(row));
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
    return {
      actor,
      change: row,
      head,
      headAuthors,
      approvals: this.approvals(row.repo, row.number),
      checks: this.checks(row.repo, row.number),
      isMaintainer: actor.kind === "human",
      mayPush: mayPush(actor, this.repo(row.sourceRepo)),
      sourceOwner: this.repo(row.sourceRepo)?.owner ?? null,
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

  /** A delivery page, not a bound on how many envelopes a transition accepts. */
  pendingEvents(): HookEvent[] {
    return this.rows(
      z.object({ envelope: z.string() }),
      "SELECT envelope FROM outbox WHERE emitted = 0 ORDER BY rowid LIMIT 32",
    ).map((row) => hookEvent.parse(JSON.parse(row.envelope)));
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

  /** Activity for a repository family (the repo and its forks), newest first. */
  events(repo: string | null, limit: number, after = 0): Activity[] {
    const bounded = Math.max(1, Math.min(200, limit));
    if (this.keyScope !== undefined) {
      const scope = this.keyScope;
      return this.rows(
        eventRow,
        `SELECT events.* FROM events
        WHERE id > ? AND (? IS NULL OR repo = ? OR repo IN (SELECT name FROM repos WHERE parent = ?))
        AND EXISTS (SELECT 1 FROM repos r WHERE r.name = events.repo
          AND (r.parent IS NULL OR (r.owner = ? AND r.owner_kind = 'key'))
          AND (? = 'all' OR COALESCE(r.parent, r.name) IN (SELECT value FROM json_each(?))))
        AND (json_type(data, '$.change') IS NULL OR EXISTS (
          SELECT 1 FROM changes c WHERE c.repo = json_extract(events.data, '$.change.repo')
            AND c.number = json_extract(events.data, '$.change.number')
            AND c.opened_kind = 'key' AND c.opened_by = ?
            AND EXISTS (SELECT 1 FROM repos s WHERE s.name = c.source_repo
              AND (s.name = c.repo OR (s.parent = c.repo AND s.owner = ? AND s.owner_kind = 'key')))))
        AND (type != 'fork' OR EXISTS (SELECT 1 FROM repos f
          WHERE f.name = json_extract(events.data, '$.fork') AND f.owner = ? AND f.owner_kind = 'key'))
        ORDER BY id DESC LIMIT ?`,
        after,
        repo,
        repo,
        repo,
        scope.keyId,
        scope.repositories === "all" ? "all" : "selected",
        JSON.stringify(scope.repositories),
        scope.keyId,
        scope.keyId,
        scope.keyId,
        bounded,
      ).map(toActivity);
    }
    if (repo === null)
      return this.rows(
        eventRow,
        "SELECT * FROM events WHERE id > ? ORDER BY id DESC LIMIT ?",
        after,
        bounded,
      ).map(toActivity);
    return this.rows(
      eventRow,
      "SELECT * FROM events WHERE id > ? AND (repo = ? OR repo IN (SELECT name FROM repos WHERE parent = ?)) ORDER BY id DESC LIMIT ?",
      after,
      repo,
      repo,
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
): Promise<
  | { kind: "delivered"; delivered: number }
  | { kind: "deferred"; delivered: number; cause: unknown }
> {
  let delivered = 0;
  try {
    for (const event of bonsai.state.pendingEvents()) {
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
