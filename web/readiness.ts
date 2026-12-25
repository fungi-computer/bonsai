import type { ChangeDetail, PolicyDecision } from "../shared/contract.js";
import { actorLabel, shortHash } from "./format.js";

/** The one plain-language owner of the backend's policy refusal reasons. */
export function policyMessage(
  reason: Extract<PolicyDecision, { allowed: false }>["reason"],
  head: string,
): string {
  const messages = {
    "changes-requested": "A reviewer requested changes. Push a fix for review.",
    "agents-cannot-request-changes":
      "A person must request changes. Agents can comment or report checks.",
    "not-open": "This Change is no longer open.",
    merging: "A merge is already in progress.",
    moved: "The proposed head moved. Review the latest commit.",
    conflict: "Resolve the conflicts and push the source branch again.",
    "needs-approval":
      "Needs one approval from someone who did not write this work.",
    "self-approval": "Someone who did not write this work must approve it.",
    "checks-failed": `Checks failed on ${shortHash(head)}.`,
    "checks-running": `Checks are still running on ${shortHash(head)}.`,
    "not-maintainer": "Only a repository maintainer can do this.",
    "agents-cannot-merge": "A person must merge this Change.",
    "agents-cannot-approve":
      "A person must approve this Change. Agent reviews are checks.",
    "not-source-writer": "You need write access to the source repository.",
    "not-authorized": "You do not have permission to do this.",
  } satisfies Record<
    Extract<PolicyDecision, { allowed: false }>["reason"],
    string
  >;
  return messages[reason];
}

/** Facts for the merge box, in conflict/check/approval/lease/moved order. */
export type ReadinessLine = {
  kind: "conflict" | "checks" | "approval" | "merging" | "moved" | "policy";
  label: string;
  tone: "success" | "error" | "neutral" | "info";
  detail?: string;
  paths?: readonly string[];
};

/** A source owner's display name may come from its Repo or graph lane. A fork
 * slug is not an identity, so without that fact we retain the repository name. */
export function readiness(
  detail: ChangeDetail,
  sourceOwner = detail.change.sourceRepo,
  name: (actor: string) => string = actorLabel,
): ReadinessLine[] {
  const { change, review } = detail;
  const conflict =
    change.conflict?.head === change.head &&
    change.conflict.target === change.target
      ? change.conflict
      : null;
  const lines: ReadinessLine[] = [
    conflict
      ? {
          kind: "conflict",
          label: `Conflicts with ${change.targetRef} in ${conflict.paths.join(", ")}`,
          detail: `${sourceOwner} needs to pull ${change.targetRef}, resolve the file and push again.`,
          paths: conflict.paths,
          tone: "error",
        }
      : // Nothing checks for conflicts before a merge is tried: claim nothing.
        {
          kind: "conflict",
          label: "Conflicts are checked when you merge",
          tone: "neutral",
        },
  ];
  const checks = review.checks.filter((check) => check.head === change.head);
  if (checks.length === 0)
    lines.push({
      kind: "checks",
      label: "No checks reported for this head",
      tone: "neutral",
    });
  else if (checks.every((check) => check.status === "passed"))
    lines.push({
      kind: "checks",
      label: `${String(checks.length)} of ${String(checks.length)} ${checks.length === 1 ? "check" : "checks"} passed`,
      tone: "success",
    });
  else
    for (const check of checks) {
      lines.push({
        kind: "checks",
        label: `${check.name} ${check.status === "queued" ? "queued" : check.status === "running" ? "running" : check.status === "failed" ? `failed on ${shortHash(change.head)}` : "passed"}`,
        tone:
          check.status === "failed"
            ? "error"
            : check.status === "passed"
              ? "success"
              : "info",
      });
    }
  for (const request of review.approvals.filter(
    (item) => item.kind === "changes_requested",
  ))
    lines.push({
      kind: "approval",
      label: `${name(request.actor)} requested changes${request.head === change.head ? " on this head" : " before the latest push"}`,
      tone: request.head === change.head ? "error" : "neutral",
    });
  const currentApprovals = review.approvals.filter(
    (approval) =>
      approval.head === change.head &&
      (approval.kind === "human" || approval.kind === "self"),
  );
  if (currentApprovals.length > 0)
    for (const approval of currentApprovals)
      lines.push({
        kind: "approval",
        label: `${name(approval.actor)} approved this head`,
        tone: "success",
      });
  else if (conflict)
    lines.push({
      kind: "approval",
      label: "Approval after the conflict is resolved",
      tone: "neutral",
    });
  else {
    const approval: ReadinessLine = {
      kind: "approval",
      label: "No approvals yet",
      tone: "neutral",
    };
    if (change.mergeable.allowed)
      approval.detail = "Merging approves it as you";
    lines.push(approval);
  }
  for (const approval of review.approvals.filter(
    (approval) =>
      approval.head !== change.head &&
      (approval.kind === "human" || approval.kind === "self"),
  ))
    lines.push({
      kind: "approval",
      label: `${name(approval.actor)} approved before the latest push`,
      tone: "neutral",
    });
  if (change.state === "merging") {
    const lease: ReadinessLine = {
      kind: "merging",
      label: `Merging into ${change.targetRef}`,
      tone: "info",
    };
    if (change.lease) lease.detail = `Started by ${name(change.lease.by)}`;
    lines.push(lease);
  }
  const reason = change.mergeable.allowed ? null : change.mergeable.reason;
  if (reason === "moved" || change.mergeFailure === "head_moved")
    lines.push({
      kind: "moved",
      label: policyMessage("moved", change.head),
      tone: "error",
    });
  if (
    reason !== null &&
    ![
      "conflict",
      "changes-requested",
      "checks-failed",
      "checks-running",
      "merging",
      "moved",
    ].includes(reason)
  )
    lines.push({
      kind: "policy",
      label: policyMessage(reason, change.head),
      tone: "neutral",
    });
  return lines;
}
