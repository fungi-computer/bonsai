import { Button } from "@fungi.computer/caps/components/button";
import { DataListHeading } from "@fungi.computer/caps/components/data-list";
import { Status } from "@fungi.computer/caps/components/status";
import { actorLabel } from "../format.js";
import type { Agent, ChangeDetail } from "../../shared/contract.js";
import { relativeTime } from "../../shared/presentation.js";
import { readiness, type ReadinessLine } from "../readiness.js";
import "./change.css";

/** Variant A: the single owner of persistent merge-readiness facts at the right of the diff. */
export function MergeBox({
  detail,
  sourceOwner,
  actors,
  moved,
  reload,
}: {
  detail: ChangeDetail;
  sourceOwner: string;
  actors: readonly Agent[];
  moved?: string;
  reload?: () => void;
}) {
  const name = (id: string) => {
    const actor = actors.find((item) => item.id === id);
    return actorLabel(actor?.name ?? id, actor?.you);
  };
  const settled =
    detail.change.state === "merged" || detail.change.state === "closed";
  const lines: ReadinessLine[] = settled
    ? [
        {
          kind: "policy",
          label:
            detail.change.state === "merged"
              ? `Merged by ${detail.change.mergedBy === null ? "unknown person" : name(detail.change.mergedBy)}`
              : `Closed by ${detail.change.closedBy === null ? "unknown person" : name(detail.change.closedBy)}`,
          tone: detail.change.state === "merged" ? "success" : "neutral",
        },
        ...detail.review.approvals
          .filter(
            (approval) =>
              approval.head === detail.change.head && approval.kind !== "agent",
          )
          .map((approval): ReadinessLine => ({
            kind: "approval",
            label:
              approval.kind === "changes_requested"
                ? `${name(approval.actor)} requested changes on this head`
                : `${name(approval.actor)} approved this head`,
            tone: approval.kind === "changes_requested" ? "error" : "success",
          })),
      ]
    : readiness(detail, sourceOwner, name);
  return (
    <aside
      className="change-merge-box"
      aria-label={settled ? "Change outcome" : "Merge readiness"}
    >
      <DataListHeading>
        {settled
          ? detail.change.state === "merged"
            ? "Merged"
            : "Closed"
          : detail.change.state === "merging"
            ? "Merging…"
            : detail.change.mergeable.allowed && moved === undefined
              ? "Ready to merge"
              : "Not ready"}
      </DataListHeading>
      {moved === undefined ? null : (
        <div className="change-moved">
          <p>{moved}</p>
          {reload ? (
            <Button size="sm" variant="outline" onClick={reload}>
              Reload
            </Button>
          ) : null}
        </div>
      )}
      <div className="change-readiness-facts">
        {lines.map((line, position) => (
          <div
            key={`${line.kind}:${String(position)}`}
            className="change-readiness-fact"
          >
            <div className="change-readiness-row">
              <Status
                size="compact"
                tone={line.tone}
                label={line.label}
                title={line.label}
              />
            </div>
            {line.detail ? (
              <p className="change-readiness-detail">{line.detail}</p>
            ) : null}
          </div>
        ))}
      </div>
      {detail.review.checks.some(
        (check) => check.head === detail.change.head,
      ) ? (
        <section className="change-check-facts">
          <DataListHeading level={3}>Checks</DataListHeading>
          {detail.review.checks
            .filter((check) => check.head === detail.change.head)
            .map((check) => (
              <div
                key={`${check.name}:${check.attemptId}`}
                className="change-check-fact"
              >
                <div className="change-readiness-row">
                  <span className="change-check-name">{check.name}</span>
                  <span>{check.status}</span>
                  {check.runUrl ? (
                    <a href={check.runUrl} target="_blank" rel="noreferrer">
                      Open run
                    </a>
                  ) : null}
                </div>
                <p className="change-readiness-detail">
                  {check.reporter} · {relativeTime(check.updatedAt)}
                </p>
              </div>
            ))}
        </section>
      ) : null}
    </aside>
  );
}
