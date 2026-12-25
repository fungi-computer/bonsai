import { useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@fungi.computer/caps/components/button";
import { Status } from "@fungi.computer/caps/components/status";
import type { ChangeDetail } from "../../shared/contract.js";
import { relativeTime } from "../../shared/presentation.js";
import { requestChecks, useEvents } from "../api.js";
import { policyMessage } from "../readiness.js";
import { reportCaughtError } from "../parts.js";
import { shortHash } from "../format.js";

function runLabel(url: string) {
  const parsed = new URL(url);
  const run = /^#run\/(\d+)$/.exec(parsed.hash)?.[1];
  return parsed.pathname.includes("/apps/trellis") && run !== undefined
    ? `Open Run #${run} in Trellis`
    : "Open run";
}

/** A successful request acknowledges dispatch; only a recorded check reports work. */
export function ChecksTab({
  detail,
  active,
}: {
  detail: ChangeDetail;
  active: boolean;
}) {
  const { change, review, actions } = detail;
  const current = review.checks.filter((check) => check.head === change.head);
  const client = useQueryClient();
  const [pending, setPending] = useState(false);
  const [requested, setRequested] = useState<{
    scope: string;
    after: number;
  } | null>(null);
  const scope = `${change.repo}#${String(change.number)}@${change.head}`;
  const events = useEvents(change.repo, active || requested?.scope === scope);
  const awaiting =
    requested?.scope === scope &&
    !events.data?.events.some(
      (event) =>
        event.id > requested.after &&
        event.type === "change.checked" &&
        event.data.change.repo === change.repo &&
        event.data.change.number === change.number &&
        event.data.change.head === change.head,
    );
  const rerun = async () => {
    setPending(true);
    try {
      // Capture the last real event before dispatch. attemptId is opaque and must
      // never be reverse-parsed into an activity id or treated as a check report.
      const baseline = await events.refetch();
      if (!baseline.isSuccess) {
        reportCaughtError(
          baseline.error,
          "The server did not return recent activity, so checks were not requested.",
        );
        return;
      }
      const after = Math.max(
        0,
        ...baseline.data.events.map((event) => event.id),
      );
      const result = await requestChecks(
        change.repo,
        change.number,
        change.head,
      );
      if (result.kind === "requested") {
        setRequested({ scope, after });
        await Promise.all([
          client.invalidateQueries({
            queryKey: ["change", change.repo, change.number],
          }),
          client.invalidateQueries({ queryKey: ["events", change.repo] }),
        ]);
      } else {
        reportCaughtError(
          new Error(
            result.kind === "moved"
              ? `Checks not requested: the proposed head moved to ${shortHash(result.head)}. Review the new commit first.`
              : `Checks not requested: ${policyMessage(result.reason, change.head)}`,
          ),
        );
        if (result.kind === "moved")
          await client.invalidateQueries({
            queryKey: ["change", change.repo, change.number],
          });
      }
    } catch (cause) {
      reportCaughtError(
        cause,
        "The server did not confirm the request to run checks.",
      );
    } finally {
      setPending(false);
    }
  };
  return (
    <section className="change-checks" aria-label="Change checks">
      <div className="change-checks-toolbar">
        <span>Checks on {shortHash(change.head)}</span>
        <Button
          size="sm"
          variant="outline"
          style={
            actions.requestChecks.allowed
              ? undefined
              : { pointerEvents: "auto" }
          }
          disabled={!actions.requestChecks.allowed || pending}
          title={
            actions.requestChecks.allowed
              ? undefined
              : policyMessage(actions.requestChecks.reason, change.head)
          }
          onClick={() => {
            void rerun();
          }}
          loading={pending}
          loadingLabel="Requesting…"
        >
          Run checks again
        </Button>
      </div>
      {awaiting ? (
        <p role="status" className="change-checks-requested">
          Requested · nothing has reported yet
        </p>
      ) : null}
      {current.length ? (
        current.map((check) => (
          <section
            key={`${check.head}:${check.name}:${check.attemptId}`}
            className="change-check-report"
          >
            <div className="change-check-heading">
              <Status
                size="compact"
                title={`${check.name} ${check.status}`}
                tone={
                  check.status === "passed"
                    ? "success"
                    : check.status === "failed"
                      ? "error"
                      : "info"
                }
                label={`${check.name} ${check.status}`}
              />
            </div>
            <div className="change-check-reporter">
              <span title={check.reporter}>{check.reporter}</span>
              <span>{relativeTime(check.updatedAt)}</span>
            </div>
            {check.summary ? (
              <pre className="change-check-summary">
                <code>{check.summary}</code>
              </pre>
            ) : null}
            {check.runUrl ? (
              <a href={check.runUrl} target="_blank" rel="noreferrer">
                {runLabel(check.runUrl)}
              </a>
            ) : null}
          </section>
        ))
      ) : (
        <p>No checks reported for this head.</p>
      )}
    </section>
  );
}
