/** Pinned approvals and check attempts, backed by native receipts. */
import { replayKey } from "@fungi.computer/cairn";
import {
  approvalResult,
  commentInput,
  commentResult,
  type CommentInput,
  type CommentResult,
  checkRequestResult,
  checkReportResult,
  type ChangeRecord,
  type ApprovalResult,
  type CheckRequestResult,
  type CheckReportResult,
  type Check,
} from "../shared/contract.js";
import type { HookEvent } from "../shared/hooks.js";
import { AppMethodRefusal } from "@fungi.computer/agar/backend-definition";
import { approvalKind, decide } from "./policy.js";
import { authorsAtHead } from "./history.js";
import { recoverExpiredLease } from "./merge.js";
import type { Bonsai, BonsaiActor } from "./service.js";

export async function approveChange(
  bonsai: Bonsai,
  actor: BonsaiActor,
  input: { repo: string; number: number; head: string },
  requestKey: string = replayKey(),
): Promise<ApprovalResult> {
  const key = `approve:${requestKey}`;
  const digest = JSON.stringify({ actor, input });
  const cached = bonsai.state.receipt(key, digest, approvalResult);
  if (cached !== null) {
    return cached.result;
  }
  const initial = await recoverExpiredLease(
    bonsai,
    bonsai.state.requireChange(input.repo, input.number),
  );
  const [authors, cloneUrl] = await Promise.all([
    authorsAtHead(bonsai, initial),
    bonsai.store.cloneUrl(initial.sourceRepo),
  ]);
  const result = bonsai.state.transition(key, digest, approvalResult, () => {
    const row = bonsai.state.requireChange(input.repo, input.number);
    if (row.head !== input.head)
      return {
        result: approvalResult.parse({ kind: "moved", head: row.head }),
        events: [],
      };
    const facts = bonsai.state.reviewFacts(actor, row, input.head, authors);
    const decision = decide("approve", facts);
    if (!decision.allowed)
      return {
        result: approvalResult.parse({
          kind: "refused",
          reason: decision.reason,
        }),
        events: [],
      };
    const exists = bonsai.state
      .approvals(row.repo, row.number)
      .some(
        (approval) =>
          approval.head === row.head &&
          approval.actor === actor.name &&
          approval.kind !== "changes_requested",
      );
    if (exists)
      return { result: approvalResult.parse({ kind: "approved" }), events: [] };
    const next = bonsai.state.reviseChange(
      { ...row, updatedAt: Date.now() },
      row.revision,
    );
    bonsai.state.approve(row.repo, row.number, {
      actor: actor.name,
      kind: approvalKind(facts),
      head: row.head,
      at: next.updatedAt,
    });
    return {
      result: approvalResult.parse({ kind: "approved" }),
      events: [
        bonsai.state.changeEvent(next, actor.name, "change.approved", cloneUrl),
      ],
    };
  });
  return result;
}

export async function requestChecks(
  bonsai: Bonsai,
  actor: BonsaiActor,
  input: {
    repo: string;
    number: number;
    head: string;
    names?: string[] | undefined;
  },
  requestKey: string = replayKey(),
): Promise<CheckRequestResult> {
  const key = `checks-request:${requestKey}`;
  const digest = JSON.stringify({ actor, input });
  const cached = bonsai.state.receipt(key, digest, checkRequestResult);
  if (cached !== null) {
    return cached.result;
  }
  const initial = await recoverExpiredLease(
    bonsai,
    bonsai.state.requireChange(input.repo, input.number),
  );
  const cloneUrl = await bonsai.store.cloneUrl(initial.sourceRepo);
  const result = bonsai.state.transition(
    key,
    digest,
    checkRequestResult,
    () => {
      const row = bonsai.state.requireChange(input.repo, input.number);
      if (row.head !== input.head)
        return {
          result: checkRequestResult.parse({ kind: "moved", head: row.head }),
          events: [],
        };
      const decision = decide(
        "requestChecks",
        bonsai.state.reviewFacts(actor, row, input.head, []),
      );
      if (!decision.allowed)
        return {
          result: checkRequestResult.parse({
            kind: "refused",
            reason: decision.reason,
          }),
          events: [],
        };
      const next = bonsai.state.reviseChange(
        { ...row, updatedAt: Date.now() },
        row.revision,
      );
      const names = [
        ...new Set(
          input.names ??
            bonsai.state
              .checks(row.repo, row.number)
              .filter((check) => check.head === row.head)
              .map((check) => check.name),
        ),
      ];
      const event =
        input.names === undefined
          ? bonsai.state.changeEvent(
              next,
              actor.name,
              "change.checks_requested",
              cloneUrl,
            )
          : bonsai.state.changeEvent(
              next,
              actor.name,
              "change.checks_requested",
              cloneUrl,
              { names },
            );
      for (const name of names)
        bonsai.state.reportCheck(row.repo, row.number, {
          head: row.head,
          name,
          status: "queued",
          reporter: actor.name,
          attemptId: event.data.eventId,
          runUrl: null,
          summary: null,
          updatedAt: next.updatedAt,
        });
      return {
        result: checkRequestResult.parse({
          kind: "requested",
          attemptId: event.data.eventId,
        }),
        events: [event],
      };
    },
  );
  return result;
}

function checkAttempt(
  bonsai: Bonsai,
  row: ChangeRecord,
  attemptId: string,
): HookEvent | null {
  const event = bonsai.state.event(attemptId);
  if (
    event === null ||
    (event.type !== "change.opened" &&
      event.type !== "change.updated" &&
      event.type !== "change.checks_requested")
  )
    return null;
  return event.data.change.repo === row.repo &&
    event.data.change.number === row.number &&
    event.data.change.head === row.head
    ? event
    : null;
}

export async function reportCheck(
  bonsai: Bonsai,
  actor: BonsaiActor,
  input: {
    repo: string;
    number: number;
    head: string;
    name: string;
    status: Check["status"];
    attemptId: string;
    runUrl?: string | undefined;
    summary?: string | undefined;
  },
  requestKey: string = replayKey(),
): Promise<CheckReportResult> {
  const key = `check-report:${requestKey}`;
  const digest = JSON.stringify({ actor, input });
  const cached = bonsai.state.receipt(key, digest, checkReportResult);
  if (cached !== null) {
    return cached.result;
  }
  const initial = await recoverExpiredLease(
    bonsai,
    bonsai.state.requireChange(input.repo, input.number),
  );
  const cloneUrl = await bonsai.store.cloneUrl(initial.sourceRepo);
  const result = bonsai.state.transition(key, digest, checkReportResult, () => {
    const row = bonsai.state.requireChange(input.repo, input.number);
    if (row.head !== input.head)
      return {
        result: checkReportResult.parse({ kind: "moved", head: row.head }),
        events: [],
      };
    const decision = decide(
      "reportCheck",
      bonsai.state.reviewFacts(actor, row, input.head, []),
    );
    if (!decision.allowed)
      return {
        result: checkReportResult.parse({
          kind: "refused",
          reason: decision.reason,
        }),
        events: [],
      };
    const attempt = checkAttempt(bonsai, row, input.attemptId);
    if (attempt === null)
      throw new AppMethodRefusal(
        "invalid",
        "That isn't a check run for this Change. Checks are reported by the run the Change started.",
      );
    const previous = bonsai.state
      .checks(row.repo, row.number)
      .find((check) => check.head === row.head && check.name === input.name);
    const runUrl = input.runUrl ?? null;
    const summary = input.summary ?? null;
    if (previous !== undefined) {
      const previousAttempt = checkAttempt(bonsai, row, previous.attemptId);
      if (
        previousAttempt !== null &&
        previousAttempt.data.activity.id > attempt.data.activity.id
      )
        return {
          result: checkReportResult.parse({ kind: "settled" }),
          events: [],
        };
      if (previous.attemptId === input.attemptId) {
        if (previous.status === "passed" || previous.status === "failed") {
          const same =
            previous.status === input.status &&
            previous.runUrl === runUrl &&
            previous.summary === summary &&
            previous.reporter === actor.name;
          return {
            result: checkReportResult.parse({
              kind: same ? "recorded" : "settled",
            }),
            events: [],
          };
        }
        if (previous.status === "running" && input.status === "queued")
          return {
            result: checkReportResult.parse({ kind: "settled" }),
            events: [],
          };
      }
    }
    const next = bonsai.state.reviseChange(
      { ...row, updatedAt: Date.now() },
      row.revision,
    );
    bonsai.state.reportCheck(row.repo, row.number, {
      head: row.head,
      name: input.name,
      status: input.status,
      reporter: actor.name,
      attemptId: input.attemptId,
      runUrl,
      summary,
      updatedAt: next.updatedAt,
    });
    const events =
      input.status === "passed" || input.status === "failed"
        ? [
            bonsai.state.changeEvent(
              next,
              actor.name,
              "change.checked",
              cloneUrl,
              { name: input.name, status: input.status },
            ),
          ]
        : [];
    return { result: checkReportResult.parse({ kind: "recorded" }), events };
  });
  return result;
}

/** Post once, with the same stored-head check and transaction as check reports. */
export async function commentChange(
  bonsai: Bonsai,
  actor: BonsaiActor,
  raw: CommentInput,
  requestKey: string = replayKey(),
): Promise<CommentResult> {
  const input = commentInput.parse(raw);
  const key = `comment:${requestKey}`;
  const digest = JSON.stringify({ actor, input });
  // Recheck repository reach even when the caller replays a prior receipt.
  const initial = bonsai.state.requireChange(input.repo, input.number);
  const cached = bonsai.state.receipt(key, digest, commentResult);
  if (cached !== null) return cached.result;
  await recoverExpiredLease(bonsai, initial);
  const cloneUrl = await bonsai.store.cloneUrl(initial.sourceRepo);
  return bonsai.state.transition(key, digest, commentResult, () => {
    const row = bonsai.state.requireChange(input.repo, input.number);
    if (row.head !== input.head)
      return {
        result: commentResult.parse({ kind: "moved", head: row.head }),
        events: [],
      };
    const decision = decide(
      "comment",
      bonsai.state.reviewFacts(actor, row, input.head, []),
    );
    if (!decision.allowed)
      return {
        result: commentResult.parse({
          kind: "refused",
          reason: decision.reason,
        }),
        events: [],
      };
    const parent =
      input.replyTo === undefined
        ? null
        : bonsai.state.requireComment(row.repo, row.number, input.replyTo);
    if (
      parent !== null &&
      (parent.replyTo !== null || parent.resolvedBy !== null)
    )
      throw new AppMethodRefusal(
        "invalid",
        "Reply to an unresolved top-level thread",
      );
    const next = bonsai.state.reviseChange(
      { ...row, updatedAt: Date.now() },
      row.revision,
    );
    const comment = bonsai.state.addComment(row.repo, row.number, {
      head: parent?.head ?? row.head,
      actor: actor.name,
      actorKind: actor.kind,
      body: input.body,
      path: parent?.path ?? input.path ?? null,
      line: parent?.line ?? input.line ?? null,
      side: parent?.side ?? input.side ?? null,
      replyTo: parent?.id ?? null,
      resolvedBy: null,
      at: next.updatedAt,
    });
    return {
      result: commentResult.parse({ kind: "recorded", comment }),
      events: [
        bonsai.state.changeEvent(
          next,
          actor.name,
          "change.commented",
          cloneUrl,
          { commentId: comment.id },
        ),
      ],
    };
  });
}

/** Only the thread author (including their identity kind) or a person maintainer resolves it. */
export async function resolveComment(
  bonsai: Bonsai,
  actor: BonsaiActor,
  input: { repo: string; number: number; head: string; commentId: number },
  requestKey: string = replayKey(),
): Promise<CommentResult> {
  const key = `comment-resolve:${requestKey}`;
  const digest = JSON.stringify({ actor, input });
  const initial = bonsai.state.requireChange(input.repo, input.number);
  const cached = bonsai.state.receipt(key, digest, commentResult);
  if (cached !== null) return cached.result;
  await recoverExpiredLease(bonsai, initial);
  const cloneUrl = await bonsai.store.cloneUrl(initial.sourceRepo);
  return bonsai.state.transition(key, digest, commentResult, () => {
    const row = bonsai.state.requireChange(input.repo, input.number);
    if (row.head !== input.head)
      return {
        result: commentResult.parse({ kind: "moved", head: row.head }),
        events: [],
      };
    const facts = bonsai.state.reviewFacts(actor, row, input.head, []);
    const decision = decide("comment", facts);
    if (!decision.allowed)
      return {
        result: commentResult.parse({
          kind: "refused",
          reason: decision.reason,
        }),
        events: [],
      };
    const thread = bonsai.state.requireComment(
      row.repo,
      row.number,
      input.commentId,
    );
    if (thread.replyTo !== null)
      throw new AppMethodRefusal(
        "invalid",
        "Resolve the top-level thread, not a reply",
      );
    if (
      !facts.isMaintainer &&
      (thread.actor !== actor.name || thread.actorKind !== actor.kind)
    )
      return {
        result: commentResult.parse({
          kind: "refused",
          reason: "not-authorized",
        }),
        events: [],
      };
    if (thread.resolvedBy !== null)
      return {
        result: commentResult.parse({ kind: "recorded", comment: thread }),
        events: [],
      };
    const next = bonsai.state.reviseChange(
      { ...row, updatedAt: Date.now() },
      row.revision,
    );
    const comment = bonsai.state.resolveComment(
      row.repo,
      row.number,
      thread.id,
      actor.name,
    );
    return {
      result: commentResult.parse({ kind: "recorded", comment }),
      events: [
        bonsai.state.changeEvent(
          next,
          actor.name,
          "change.comment_resolved",
          cloneUrl,
          { commentId: comment.id },
        ),
      ],
    };
  });
}

/** A human review blocks this head; a new push leaves it as history. */
export async function requestChanges(
  bonsai: Bonsai,
  actor: BonsaiActor,
  input: { repo: string; number: number; head: string; body: string },
  requestKey: string = replayKey(),
): Promise<CommentResult> {
  const key = `request-changes:${requestKey}`;
  const digest = JSON.stringify({ actor, input });
  const initial = bonsai.state.requireChange(input.repo, input.number);
  const cached = bonsai.state.receipt(key, digest, commentResult);
  if (cached !== null) return cached.result;
  await recoverExpiredLease(bonsai, initial);
  const [authors, cloneUrl] = await Promise.all([
    authorsAtHead(bonsai, initial),
    bonsai.store.cloneUrl(initial.sourceRepo),
  ]);
  return bonsai.state.transition(key, digest, commentResult, () => {
    const row = bonsai.state.requireChange(input.repo, input.number);
    if (row.head !== input.head)
      return {
        result: commentResult.parse({ kind: "moved", head: row.head }),
        events: [],
      };
    const decision = decide(
      "requestChanges",
      bonsai.state.reviewFacts(actor, row, input.head, authors),
    );
    if (!decision.allowed)
      return {
        result: commentResult.parse({
          kind: "refused",
          reason: decision.reason,
        }),
        events: [],
      };
    const next = bonsai.state.reviseChange(
      { ...row, updatedAt: Date.now() },
      row.revision,
    );
    bonsai.state.approve(row.repo, row.number, {
      actor: actor.name,
      kind: "changes_requested",
      head: row.head,
      at: next.updatedAt,
    });
    const comment = bonsai.state.addComment(row.repo, row.number, {
      head: row.head,
      actor: actor.name,
      actorKind: actor.kind,
      body: input.body,
      path: null,
      line: null,
      side: null,
      replyTo: null,
      resolvedBy: null,
      at: next.updatedAt,
    });
    return {
      result: commentResult.parse({ kind: "recorded", comment }),
      events: [
        bonsai.state.changeEvent(
          next,
          actor.name,
          "change.changes_requested",
          cloneUrl,
          { commentId: comment.id },
        ),
      ],
    };
  });
}
