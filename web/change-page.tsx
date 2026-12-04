import {
  Tooltip,
  TooltipTrigger,
  TooltipContent,
} from "@fungi.computer/caps/components/tooltip";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Alert } from "@fungi.computer/caps/components/alert";
import { Disclosure } from "@fungi.computer/caps/components/disclosure";
import { Button } from "@fungi.computer/caps/components/button";
import {
  DataList,
  DataListHeading,
  DataRow,
} from "@fungi.computer/caps/components/data-list";
import { InlineCode } from "@fungi.computer/caps/components/inline-code";
import { Status } from "@fungi.computer/caps/components/status";
import type {
  ApprovalResult,
  Check,
  MergeResult,
  PolicyDecision,
} from "../shared/contract.js";
import {
  useAgents,
  useChange,
  useChanges,
  useEvents,
  useGraph,
  useRepo,
  mergeChange,
  approveChange,
  closeChange,
} from "./api.js";
import { BonsaiBoard, type BoardTile } from "./board.js";
import { NetworkGraph } from "./network-graph.js";
import {
  AgentMark,
  AgentName,
  agentColors,
  type AgentColors,
  Failure,
  reportCaughtError,
  Loading,
} from "./parts.js";
import { actorLabel, firstLine, relativeTime, shortHash } from "./format.js";
import { href, Link, useRouter } from "./router.js";
import {
  changeStatusLabel,
  changeStatusTone,
  needsAttention,
} from "./change-rows.js";
import { RepoNavigation } from "./repo-navigation.js";
import { useWorkingNow } from "./working-now.js";
import { DiffView, Markdown } from "./views.js";

function policyMessage(
  reason: Extract<PolicyDecision, { allowed: false }>["reason"],
  head: string,
): string {
  const messages = {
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

function mergeMessage(result: MergeResult, head: string): string {
  switch (result.kind) {
    case "merging":
      return "Merging…";
    case "merged":
      return `Merged as ${shortHash(result.after)}.`;
    case "moved":
      // Covers both a moved source head and an exhausted stale-CAS retry
      // against a moved target: `result.head` is only meaningful for the
      // former, so the wording names neither specifically.
      return "The merge did not complete because the branch moved. Review the refreshed Change and merge again.";
    case "conflict":
      return `Conflicts in ${result.paths.join(", ")}. Update the source branch, resolve and push again.`;
    case "refused":
      return `Merge refused: ${policyMessage(result.reason, head)}`;
  }
}

function approvalRefusalMessage(
  result: Exclude<ApprovalResult, { kind: "approved" }>,
  head: string,
): string {
  return result.kind === "moved"
    ? `The reviewed head moved to ${shortHash(result.head)}. Review the refreshed Change before approving.`
    : `Approval refused: ${policyMessage(result.reason, head)}`;
}

function ReviewCheck({
  check,
  head,
  colors,
}: {
  check: Check;
  head: string;
  colors: AgentColors;
}) {
  const [open, setOpen] = useState(false);
  return (
    <Disclosure
      size="row"
      open={open}
      onOpenChange={setOpen}
      summary={check.name}
      trailing={check.head !== head ? "Earlier head" : undefined}
      leading={
        <Status
          size="compact"
          tone={
            check.status === "passed"
              ? "success"
              : check.status === "failed"
                ? "error"
                : check.status === "running"
                  ? "info"
                  : "neutral"
          }
          motion={check.status === "running" ? "bounce" : "none"}
          label={check.status}
        />
      }
    >
      <div className="space-y-1 break-words text-xs text-[var(--stipe-fg-muted)]">
        <p className="font-medium text-[var(--color-base-content)]">
          {check.name}
        </p>
        <p>
          <AgentName name={check.reporter} colors={colors} /> ·{" "}
          {relativeTime(check.updatedAt)} · {shortHash(check.head)}
        </p>
        {check.head !== head ? <p>Before the latest push</p> : null}
        {check.summary ? <p>{check.summary}</p> : null}
        {check.runUrl ? (
          <a href={check.runUrl} target="_blank" rel="noreferrer">
            Run ›
          </a>
        ) : null}
      </div>
    </Disclosure>
  );
}

export function ChangePage({ repo, number }: { repo: string; number: number }) {
  const detail = useChange(repo, number);
  const list = useChanges(repo);
  const graph = useGraph(repo);
  const repoDetail = useRepo(repo);
  const events = useEvents(repo);
  const recentPushes = useWorkingNow(events.data?.events ?? []);
  const agents = useAgents();
  const colors = useMemo(() => agentColors(agents.data?.agents), [agents.data]);
  const client = useQueryClient();
  const { go } = useRouter();
  const [pending, setPending] = useState<"merge" | "approve" | "close" | null>(
    null,
  );
  const merging =
    pending === "merge" || detail.data?.change.state === "merging";
  const waitingForMerge = detail.data?.change.state === "merging";
  const refreshChange = detail.refetch;
  useEffect(() => {
    if (!waitingForMerge) return;
    const timer = window.setInterval(() => {
      void refreshChange();
    }, 1000);
    return () => {
      window.clearInterval(timer);
    };
  }, [waitingForMerge, refreshChange]);
  // Tracks whether polling has actually observed this Change as "merging",
  // so a settled background merge can be told apart from the brief window
  // right after the click, before the first refetch lands.
  const sawMerging = useRef(false);
  useEffect(() => {
    if (waitingForMerge) sawMerging.current = true;
  }, [waitingForMerge]);
  useEffect(() => {
    sawMerging.current = false;
  }, [repo, number]);
  const [wide, setWide] = useState(false);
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
  const [outcome, setOutcome] = useState<string | null>(null);
  // RepoNavigation only shows this target while its own route.tab is
  // "overview" (never true here, the Change page always passes "changes"),
  // so the slot stays unused; same `controlsTarget` plumbing as pages.tsx.
  const [, setControlsTarget] = useState<HTMLDivElement | null>(null);
  const changes = list.data?.changes ?? [];
  const index = changes.findIndex(
    (change) => change.repo === repo && change.number === number,
  );
  const previous = index > 0 ? changes[index - 1] : undefined;
  const next = index >= 0 ? changes[index + 1] : undefined;
  const openChangeCount = changes.filter(
    (item) => item.state === "open" || item.state === "merging",
  ).length;
  const changesNeedAttention = changes.some(needsAttention);
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.repeat ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        pending !== null
      )
        return;
      if (
        event.target instanceof HTMLElement &&
        event.target.closest(
          "input,textarea,select,[contenteditable=true],[role=textbox]",
        )
      )
        return;
      const target =
        event.key === "[" ? previous : event.key === "]" ? next : undefined;
      if (!target) return;
      event.preventDefault();
      go(href({ page: "change", repo: target.repo, number: target.number }));
    };
    document.addEventListener("keydown", keydown);
    return () => {
      document.removeEventListener("keydown", keydown);
    };
  }, [previous, next, go, pending]);
  // A Change review is never blocked by the repo/activity reads behind the
  // nav header: those only decorate RepoNavigation, which degrades to
  // nothing on its own (below) if repos.get or activity.list is pending or
  // failed. Only the Change's own query gates this page.
  if (detail.isPending || detail.isError)
    return (
      <div className="space-y-3">
        <Link
          to={href({
            page: "repo",
            repo,
            tab: "changes",
            ref: null,
            path: "",
            file: null,
          })}
        >
          Back to Changes
        </Link>
        <BonsaiBoard
          columns={1}
          rowHeight={0}
          placements={[{ id: "head", col: 0, row: 0, w: 1, h: 1 }]}
          tiles={[
            {
              id: "head",
              title: `${repo} · Change #${String(number)}`,
              autoHeight: true,
              body: detail.isPending ? (
                <Loading label="Loading change" />
              ) : (
                <Failure
                  error={detail.error}
                  retry={() => {
                    void detail.refetch();
                  }}
                />
              ),
            },
          ]}
        />
      </div>
    );
  const { change, commits, diff, review, actions } = detail.data;
  const conflict = change.conflict;
  // A settled background merge always leaves a typed mergeFailure (caught
  // below -- access_changed, sync_failed, or head_moved) or a conflict
  // matching the current head; the last branch below is defensive, so a
  // stuck "Merging…" never has nothing to show once polling has actually
  // observed this Change as "merging" and its state has since left that.
  // (Before that observation, the row may still be showing the pre-click
  // snapshot; `sawMerging` tells the two apart.)
  const displayedOutcome =
    change.mergeFailure === "access_changed"
      ? "Merge failed: access changed"
      : change.mergeFailure === "sync_failed"
        ? "Merge failed · Retry"
        : change.mergeFailure === "head_moved"
          ? change.mergedCommit !== null
            ? `Merged as ${shortHash(change.mergedCommit)}. Review the new head before merging again.`
            : "The source moved. Review the refreshed Change and merge again."
          : outcome === "Merging…" && change.state !== "merging"
            ? change.state === "merged" && change.mergedCommit !== null
              ? `Merged as ${shortHash(change.mergedCommit)}.`
              : conflict !== null && conflict.head === change.head
                ? mergeMessage(
                    {
                      kind: "conflict",
                      paths: conflict.paths,
                      head: change.head,
                    },
                    change.head,
                  )
                : sawMerging.current
                  ? "The merge did not complete: the Change is still open and reported no conflict. Review it before merging again."
                  : outcome
            : outcome;
  const reviewActions = {
    merge: async () => {
      // A second merge click starts a fresh observation window: without
      // this, a prior merge's "seen merging" would stick, and the
      // defensive fallback above could flash before this click's own
      // first poll confirms "merging" again.
      sawMerging.current = false;
      const result = await mergeChange(change.repo, change.number, change.head);
      const message = mergeMessage(result, change.head);
      if (result.kind === "merged" || result.kind === "merging")
        setOutcome(message);
      else reportCaughtError(new Error(message));
    },
    approve: async () => {
      const result = await approveChange(
        change.repo,
        change.number,
        change.head,
      );
      if (result.kind === "approved")
        setOutcome(`Approved ${shortHash(change.head)}.`);
      else
        reportCaughtError(
          new Error(approvalRefusalMessage(result, change.head)),
        );
    },
    close: async () => {
      const result = await closeChange(change.repo, change.number);
      if (result.allowed) setOutcome("Change closed.");
      else
        reportCaughtError(
          new Error(
            `Close refused: ${policyMessage(result.reason, change.head)}`,
          ),
        );
    },
  };
  const perform = async (action: keyof typeof reviewActions) => {
    setPending(action);
    setOutcome(null);
    try {
      await reviewActions[action]();
      await Promise.all(
        ["change", "changes", "graph", "events", "repo"].map((key) =>
          client.invalidateQueries({ queryKey: [key, repo] }),
        ),
      );
    } catch (error) {
      if (error instanceof Error) reportCaughtError(error);
      else
        reportCaughtError(
          new Error("Internal error, ref bonsai-review-action"),
        );
    } finally {
      setPending(null);
    }
  };
  const laneIds = new Set(
    graph.data?.lanes
      .filter(
        (lane) =>
          (lane.repo === change.repo && lane.ref === change.targetRef) ||
          (lane.repo === change.sourceRepo && lane.ref === change.sourceRef),
      )
      .map((lane) => lane.id),
  );
  const laneGraph = graph.data
    ? {
        ...graph.data,
        lanes: graph.data.lanes.filter((lane) => laneIds.has(lane.id)),
        nodes: graph.data.nodes.filter((node) =>
          node.lanes.some((id) => laneIds.has(id)),
        ),
      }
    : null;
  // Nothing real to draw: an empty lane graph (0 lanes and nodes) is as
  // good as none for this tile, same as `laneGraph === null`.
  const hasLaneGraph =
    laneGraph !== null &&
    (laneGraph.lanes.length > 0 || laneGraph.nodes.length > 0);
  const fileCount = diff.files.length + diff.omittedFiles;
  const sourceOwner =
    laneGraph?.lanes.find(
      (lane) =>
        lane.repo === change.sourceRepo && lane.ref === change.sourceRef,
    )?.owner ?? change.sourceRepo;
  const merged = change.state === "merged";
  const closed = change.state === "closed";
  const mergeReason = change.mergeable.allowed
    ? undefined
    : policyMessage(change.mergeable.reason, change.head);
  const mergeButton = (
    <Button
      variant="primary"
      loading={merging}
      disabled={!change.mergeable.allowed || pending !== null}
      onClick={() => void perform("merge")}
    >
      {merging ? "Merging…" : `Merge into ${change.targetRef}`}
    </Button>
  );
  const currentChecks = review.checks.filter(
    (check) => check.head === change.head,
  );
  const tiles: BoardTile[] = [
    {
      id: "head",
      title: "Change",
      autoHeight: true,
      status: (
        <Status
          label={changeStatusLabel(change.status)}
          tone={changeStatusTone[change.status]}
          size="compact"
        />
      ),
      body: (
        <div className="space-y-3">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="flex min-w-0 items-center gap-3">
              <AgentMark
                name={
                  merged
                    ? (change.mergedBy ?? change.openedBy)
                    : change.openedBy
                }
                colors={colors}
                size="lg"
              />
              <div className="min-w-0">
                <h1 className="caps-card-title">
                  #{change.number} {change.title}
                </h1>
                <p className="text-sm">
                  <AgentName
                    name={
                      merged
                        ? (change.mergedBy ?? change.openedBy)
                        : change.openedBy
                    }
                    colors={colors}
                  />{" "}
                  {merged
                    ? "merged"
                    : closed
                      ? "proposed merging"
                      : "wants to merge"}{" "}
                  <InlineCode>
                    {change.sourceRepo}/{change.sourceRef}
                  </InlineCode>{" "}
                  into{" "}
                  <InlineCode>
                    {change.repo}/{change.targetRef}
                  </InlineCode>
                </p>
              </div>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              {actions.approve.allowed ? (
                <Button
                  variant="outline"
                  disabled={pending !== null}
                  onClick={() => void perform("approve")}
                >
                  {pending === "approve" ? "Approving…" : "Approve"}
                </Button>
              ) : null}
              {actions.close.allowed ? (
                <Button
                  variant="outline"
                  disabled={pending !== null}
                  onClick={() => void perform("close")}
                >
                  {pending === "close" ? "Closing…" : "Close"}
                </Button>
              ) : null}
              {merged ? (
                change.mergedCommit !== null ? (
                  <Button variant="outline" asChild>
                    <Link
                      to={href({
                        page: "commit",
                        repo: change.repo,
                        hash: change.mergedCommit,
                      })}
                    >
                      View commit
                    </Link>
                  </Button>
                ) : null
              ) : closed ? null : change.mergeable.allowed ? (
                mergeButton
              ) : (
                <Tooltip>
                  <TooltipTrigger asChild>
                    <span tabIndex={0} aria-label={mergeReason}>
                      {mergeButton}
                    </span>
                  </TooltipTrigger>
                  <TooltipContent>{mergeReason}</TooltipContent>
                </Tooltip>
              )}
            </div>
          </div>
          <p className="text-sm text-[var(--stipe-fg-muted)]">
            {merged
              ? `${String(commits.length)} ${commits.length === 1 ? "commit" : "commits"}`
              : `${String(change.ahead)} ahead · ${String(change.behind)} behind`}{" "}
            · {fileCount} {fileCount === 1 ? "file" : "files"} · +
            {diff.additions} / −{diff.deletions} · updated{" "}
            {relativeTime(change.updatedAt)} · head{" "}
            <InlineCode>{shortHash(change.head)}</InlineCode>
            {merged && change.mergedCommit !== null ? (
              <>
                {" "}
                · merged as{" "}
                <InlineCode>{shortHash(change.mergedCommit)}</InlineCode>
              </>
            ) : null}
          </p>
          {change.body ? (
            <div className="bonsai-change-body">
              <Markdown text={change.body} />
            </div>
          ) : null}
          {change.conflict ? (
            <Alert
              tone="warning"
              title="Resolve conflicts before merging"
              description={`Bonsai recorded conflicts in ${change.conflict.paths.join(", ")}. Update ${sourceOwner}/${change.sourceRef} from ${change.targetRef}, resolve the files and push again.`}
            />
          ) : !merged && !change.mergeable.allowed ? (
            <p className="text-sm text-[var(--stipe-fg-muted)]">
              {mergeReason}
            </p>
          ) : null}
          {displayedOutcome && !merged ? (
            <p role="status">{displayedOutcome}</p>
          ) : null}
        </div>
      ),
    },
    {
      id: "lane",
      title: "Lane",
      autoHeight: true,
      body: (
        <>
          {graph.isError ? (
            <Failure
              error={graph.error}
              retry={() => {
                void graph.refetch();
              }}
            />
          ) : graph.isPending ? (
            <Loading label="Loading lane" />
          ) : hasLaneGraph ? (
            <NetworkGraph
              shortLabels
              graph={laneGraph}
              colors={colors}
              fresh={new Set()}
              onSelect={(node) => {
                go(
                  href({
                    page: "commit",
                    repo: node.origin ?? change.sourceRepo,
                    hash: node.hash,
                  }),
                );
              }}
            />
          ) : null}
          <p className="text-xs text-[var(--stipe-fg-muted)]">
            Reviewed head <InlineCode>{shortHash(change.head)}</InlineCode> ·
            target <InlineCode>{shortHash(change.target)}</InlineCode>
            {change.base
              ? ` · base ${shortHash(change.base)}`
              : " · no shared base"}
          </p>
        </>
      ),
    },
    {
      id: "commits",
      title: "Commits",
      autoHeight: true,
      body: (
        <DataList density="compact">
          {commits.map(({ commit, agent }) => (
            <DataRow key={commit.hash} className="bonsai-review-row">
              <Link
                className="min-w-0 truncate"
                title={firstLine(commit.message)}
                to={href({
                  page: "commit",
                  repo: change.sourceRepo,
                  hash: commit.hash,
                })}
              >
                {firstLine(commit.message)}
              </Link>
              <span
                className="flex shrink-0 items-center gap-2 text-xs text-[var(--stipe-fg-muted)]"
                title={`${actorLabel(agent ?? commit.author.name, colors.get(agent ?? commit.author.name)?.you)} · ${relativeTime(commit.committedAt * 1000)}`}
              >
                <span className="max-w-20 truncate">
                  {agent ? (
                    <AgentName name={agent} colors={colors} />
                  ) : (
                    actorLabel(
                      commit.author.name,
                      colors.get(commit.author.name)?.you,
                    )
                  )}
                </span>
                <span className="font-mono">{shortHash(commit.hash)}</span>
              </span>
            </DataRow>
          ))}
        </DataList>
      ),
    },
    {
      id: "files",
      title: "Files",
      autoHeight: true,
      body: (
        <>
          <DataList density="compact">
            {diff.files.map((file) => (
              <DataRow key={file.path} className="bonsai-review-row">
                <Button
                  variant="link"
                  size="sm"
                  className="min-w-0 max-w-full justify-start px-0"
                  onClick={() =>
                    document
                      .getElementById(`change-file-${file.path}`)
                      ?.scrollIntoView({ block: "start" })
                  }
                >
                  <span className="truncate">{file.path}</span>
                </Button>
                <span className="text-xs text-[var(--stipe-fg-muted)]">
                  +{file.additions} / −{file.deletions}
                </span>
              </DataRow>
            ))}
          </DataList>
          {diff.omittedFiles > 0 ? (
            <p>{diff.omittedFiles} files omitted from this bounded diff.</p>
          ) : null}
        </>
      ),
    },
    {
      id: "diff",
      title: "Diff",
      autoHeight: true,
      body: diff.files.length ? (
        <div className="space-y-4">
          {diff.files.map((file) => (
            <section key={file.path} id={`change-file-${file.path}`}>
              <DiffView file={file} />
            </section>
          ))}
        </div>
      ) : (
        <p>No changed files in this comparison.</p>
      ),
    },
    {
      id: "review",
      title: "Review",
      autoHeight: true,
      status:
        currentChecks.length > 0 ? (
          <span className="text-xs text-[var(--stipe-fg-muted)]">
            {currentChecks.filter((check) => check.status === "passed").length}{" "}
            of {currentChecks.length} passed
          </span>
        ) : undefined,
      body: (
        <div className="space-y-3">
          {currentChecks.length === 0 ? (
            <p>No checks reported for this head.</p>
          ) : null}
          {!review.approvals.some(
            (approval) => approval.head === change.head,
          ) ? (
            <p>No approvals for this head.</p>
          ) : null}
          {review.checks.length > 0 ? (
            <section>
              <DataListHeading level={3}>Checks</DataListHeading>
              <DataList density="compact">
                {review.checks.map((check) => (
                  <li key={`${check.head}:${check.name}:${check.attemptId}`}>
                    <ReviewCheck
                      check={check}
                      head={change.head}
                      colors={colors}
                    />
                  </li>
                ))}
              </DataList>
            </section>
          ) : null}
          {review.approvals.length > 0 ? (
            <section>
              <DataListHeading level={3}>Approvals</DataListHeading>
              <DataList density="compact">
                {review.approvals.map((approval) => (
                  <DataRow
                    key={`${approval.actor}:${approval.head}`}
                    className="bonsai-review-row"
                  >
                    {approval.head === change.head ? (
                      <span className="truncate">
                        <AgentName name={approval.actor} colors={colors} /> ·{" "}
                        {approval.kind === "self" ? "self-approved · " : null}
                        {relativeTime(approval.at)}
                      </span>
                    ) : (
                      <span
                        className="truncate text-xs text-[var(--stipe-fg-muted)]"
                        title={`${approval.actor} approved ${shortHash(approval.head)} before the latest push`}
                      >
                        {approval.actor}{" "}
                        {approval.kind === "self"
                          ? "self-approved"
                          : "approved"}{" "}
                        {shortHash(approval.head)} · before the latest push
                      </span>
                    )}
                  </DataRow>
                ))}
              </DataList>
            </section>
          ) : null}
        </div>
      ),
    },
  ];
  const shown = tiles.filter(
    (tile) =>
      // Nothing real to show once settled: hide the whole tile (heading,
      // zoom controls included), not just the body's inner spinner.
      tile.id !== "lane" || graph.isPending || graph.isError || hasLaneGraph,
  );
  const board = (ids: readonly string[]) => (
    <BonsaiBoard
      placements={ids
        .filter((id) => shown.some((tile) => tile.id === id))
        .map((id, row) => ({ id, col: 0, row, w: 1, h: 1 }))}
      tiles={shown.filter((tile) => ids.includes(tile.id))}
      columns={1}
      rowHeight={0}
    />
  );
  return (
    <div className="space-y-3">
      {repoDetail.data ? (
        <RepoNavigation
          detail={repoDetail.data}
          route={{
            page: "repo",
            repo,
            tab: "changes",
            ref: null,
            path: "",
            file: null,
          }}
          working={recentPushes.length}
          changes={openChangeCount}
          needsAttention={changesNeedAttention}
          controlsTarget={setControlsTarget}
        />
      ) : null}
      <nav
        aria-label="Change neighbours"
        className="flex flex-wrap gap-4 text-sm"
      >
        {previous ? (
          <Link
            to={href({
              page: "change",
              repo: previous.repo,
              number: previous.number,
            })}
          >
            Previous change #{previous.number}
          </Link>
        ) : null}
        {next ? (
          <Link
            to={href({ page: "change", repo: next.repo, number: next.number })}
          >
            Next change #{next.number}
          </Link>
        ) : null}
      </nav>
      {board(["head"])}
      {wide ? (
        <div className="grid items-start gap-3 lg:grid-cols-[minmax(0,1fr)_minmax(0,3fr)]">
          <div className="min-w-0">{board(["lane", "commits", "files"])}</div>
          <div className="min-w-0">{board(["diff", "review"])}</div>
        </div>
      ) : (
        board(["review", "diff", "lane", "commits", "files"])
      )}
    </div>
  );
}
