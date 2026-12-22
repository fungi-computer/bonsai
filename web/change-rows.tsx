import {
  changeStatusLabel,
  changeStatusTone,
  relativeTime,
} from "../shared/presentation.js";
import { DataList, DataRow } from "@fungi.computer/caps/components/data-list";
import { Status } from "@fungi.computer/caps/components/status";
import type { Change } from "../shared/contract.js";
import { AgentName, type AgentColors } from "./parts.js";
import { href, Link } from "./router.js";

export function ChangeRows({
  changes,
  colors,
}: {
  changes: readonly Change[];
  colors: AgentColors;
}) {
  return (
    <DataList density="compact" className="bonsai-change-list">
      {changes.map((change) => (
        <DataRow
          key={`${change.repo}:${String(change.number)}`}
          className="bonsai-change-row"
        >
          <Link
            to={href({
              page: "change",
              repo: change.repo,
              number: change.number,
            })}
            title={`${change.title} · ${change.sourceRepo}/${change.sourceRef} → ${change.targetRef}`}
          >
            <Status
              size="compact"
              tone={changeStatusTone[change.status]}
              label={changeStatusLabel(change.status)}
            />
            <span className="bonsai-change-number">#{change.number}</span>
            <span className="bonsai-change-title">{change.title}</span>
            <AgentName name={change.openedBy} colors={colors} />
            <span
              className="bonsai-change-source"
              title={`${change.sourceRepo}/${change.sourceRef} → ${change.targetRef}`}
            >
              <span className="bonsai-change-source-repo">
                <bdi dir="ltr">{change.sourceRepo}</bdi>
              </span>
              <span className="bonsai-change-source-refs">
                /{change.sourceRef} → {change.targetRef}
              </span>
            </span>
            <span className="bonsai-change-distance">
              {change.state === "open" ? (
                <>
                  {change.ahead} ahead
                  {change.behind ? ` · ${String(change.behind)} behind` : ""}
                </>
              ) : change.state === "merging" ? (
                "merging"
              ) : null}
            </span>
            <time>{relativeTime(change.updatedAt)}</time>
          </Link>
        </DataRow>
      ))}
    </DataList>
  );
}
