import { useEffect, useState } from "react";
import { ChevronRight } from "lucide-react";
import {
  DataList,
  DataListHeading,
  DataRow,
} from "@fungi.computer/caps/components/data-list";
import { Status } from "@fungi.computer/caps/components/status";
import { Button } from "@fungi.computer/caps/components/button";
import { EmptyState } from "@fungi.computer/caps/blocks/empty-state";
import type { Change } from "../../shared/contract.js";
import {
  changeStatusLabel,
  changeStatusTone,
  relativeTime,
} from "../../shared/presentation.js";
import { useChange, useQueue } from "../api.js";
import {
  AgentName,
  Failure,
  useReadFailure,
  Loading,
  reportCaughtError,
  type AgentColors,
} from "../parts.js";
import { groupChanges, queueSummary } from "../review-queue.js";
import { readiness } from "../readiness.js";
import { href, useRouter } from "../router.js";
import { HomeLoading } from "./home-loading.js";

const sections = [
  ["needsYou", "Needs you"],
  ["checksRunning", "Checks running"],
  ["waitingOnAgent", "Waiting on an agent"],
  ["merging", "Merging"],
] as const;
const keyOf = (change: Change) => `${change.repo}#${String(change.number)}`;

function Preview({ change }: { change: Change }) {
  const detail = useChange(change.repo, change.number);
  useReadFailure(
    "Repository",
    detail.data === undefined ? null : detail.error,
    detail.refetch,
  );
  const { go } = useRouter();
  return (
    <aside className="bonsai-queue-preview" aria-label="Change preview">
      <h2>{change.title}</h2>
      <p className="bonsai-home-summary">
        {change.repo} · #{change.number} · {change.openedBy}
      </p>
      {detail.isPending ? (
        <Loading label="Loading Change preview" />
      ) : detail.isError && detail.data === undefined ? (
        <Failure
          what="Repository"
          error={detail.error}
          retry={() => {
            void detail.refetch();
          }}
        />
      ) : (
        <>
          <p className="bonsai-preview-branch">
            {detail.data.change.sourceRepo}/{detail.data.change.sourceRef} →{" "}
            {detail.data.change.targetRef}
          </p>
          <DataListHeading level={3}>Readiness</DataListHeading>
          <div className="bonsai-preview-readiness">
            {readiness(detail.data).map((line, index) => (
              <div key={`${line.kind}-${String(index)}`}>
                <Status size="compact" tone={line.tone} label={line.label} />
                {line.detail ? (
                  <p className="bonsai-home-summary">{line.detail}</p>
                ) : null}
              </div>
            ))}
          </div>
          <DataListHeading level={3} aside={detail.data.diff.files.length}>
            Files
          </DataListHeading>
          <DataList density="compact">
            {detail.data.diff.files.map((file) => (
              <DataRow key={file.path} className="bonsai-preview-file">
                <span title={file.path}>{file.path}</span>
                <span>
                  +{file.additions} −{file.deletions}
                </span>
              </DataRow>
            ))}
          </DataList>
          {detail.data.diff.omittedFiles > 0 ? (
            <p className="bonsai-home-summary">
              {detail.data.diff.omittedFiles} files omitted from this diff
            </p>
          ) : null}
        </>
      )}
      <Button
        className="bonsai-open-change"
        variant="outline"
        size="sm"
        onClick={() => {
          go(
            href({ page: "change", repo: change.repo, number: change.number }),
          );
        }}
      >
        Open Change #{change.number}
      </Button>
    </aside>
  );
}

export function Queue({ colors }: { colors: AgentColors }) {
  const queue = useQueue();
  const partialError = queue.data.length > 0 ? queue.error : null;
  useEffect(() => {
    if (partialError) reportCaughtError(partialError);
  }, [partialError]);
  const [wide, setWide] = useState(
    () => matchMedia("(min-width: 1024px)").matches,
  );
  useEffect(() => {
    const media = matchMedia("(min-width: 1024px)");
    const update = () => {
      setWide(media.matches);
    };
    update();
    media.addEventListener("change", update);
    return () => {
      media.removeEventListener("change", update);
    };
  }, []);
  const { go } = useRouter();
  const [selectedKey, setSelectedKey] = useState<string | null>(null);
  const [showDone, setShowDone] = useState(false);
  const groups = groupChanges(queue.data);
  const open = sections.flatMap(([key]) => groups[key]);
  const visible = showDone ? [...open, ...groups.done] : open;
  const selected =
    visible.find((change) => keyOf(change) === selectedKey) ?? visible[0];
  const rows = (changes: readonly Change[]) => (
    <DataList density="compact">
      {changes.map((change) => (
        <DataRow key={keyOf(change)} className="bonsai-queue-item">
          <button
            type="button"
            className="bonsai-queue-row"
            aria-pressed={wide ? selected === change : undefined}
            title={`${change.repo} #${String(change.number)} · ${change.title} · ${changeStatusLabel(change.status)}`}
            onClick={() => {
              if (wide) setSelectedKey(keyOf(change));
              else
                go(
                  href({
                    page: "change",
                    repo: change.repo,
                    number: change.number,
                  }),
                );
            }}
          >
            <Status
              size="compact"
              tone={changeStatusTone[change.status]}
              label={
                <span className="bonsai-queue-status-label">
                  {changeStatusLabel(change.status)}
                </span>
              }
            />
            <span className="bonsai-queue-repo">{change.repo}</span>
            <span className="bonsai-queue-number">#{change.number}</span>
            <span className="bonsai-queue-title">{change.title}</span>
            <AgentName name={change.openedBy} colors={colors} />
            <span className="bonsai-queue-ahead">
              {change.state === "open" ? `${String(change.ahead)} ahead` : null}
            </span>
            <time>{relativeTime(change.updatedAt)}</time>
          </button>
        </DataRow>
      ))}
    </DataList>
  );
  return (
    <section aria-label="Changes" className="bonsai-home-frame">
      {queue.error && queue.data.length === 0 ? (
        <Failure
          what="Review queue"
          error={queue.error}
          retry={() => {
            void queue.refetch();
          }}
        />
      ) : null}
      {queue.isPending && queue.data.length === 0 ? (
        <HomeLoading label="Loading Changes" />
      ) : queue.error && queue.data.length === 0 ? null : (
        <>
          <p className="bonsai-home-summary">{queueSummary(queue.data)}</p>
          <div className="bonsai-queue-layout">
            <div className="bonsai-queue-list">
              {open.length === 0 ? (
                <EmptyState
                  variant="quiet"
                  title="No Changes need you"
                  description="New work appears here when an agent pushes ahead of main."
                />
              ) : null}
              {sections.map(([key, label]) =>
                groups[key].length ? (
                  <section key={key} aria-label={label}>
                    <DataListHeading aside={groups[key].length}>
                      {label}
                    </DataListHeading>
                    {rows(groups[key])}
                  </section>
                ) : null,
              )}
              {groups.done.length > 0 ? (
                <Button
                  size="sm"
                  variant="ghost"
                  aria-expanded={showDone}
                  onClick={() => {
                    setShowDone(!showDone);
                  }}
                >
                  <ChevronRight
                    aria-hidden="true"
                    size={14}
                    className={showDone ? "bonsai-done-expanded" : undefined}
                  />
                  Merged and closed {groups.done.length}
                </Button>
              ) : null}
              {showDone ? rows(groups.done) : null}
            </div>
            {wide && selected ? (
              <Preview key={keyOf(selected)} change={selected} />
            ) : null}
          </div>
        </>
      )}
    </section>
  );
}
