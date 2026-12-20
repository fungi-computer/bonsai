import { policyMessage } from "../readiness.js";
import { useChrome, type ChromeCommand } from "@fungi.computer/agar/react";
import { useEffect, useMemo, useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@fungi.computer/caps/components/button";
import { DataList, DataRow } from "@fungi.computer/caps/components/data-list";
import { InlineCode } from "@fungi.computer/caps/components/inline-code";
import type { ApprovalResult, MergeResult } from "../../shared/contract.js";
import {
  useAgents,
  useChange,
  useChanges,
  useGraph,
  useRepo,
  mergeChange,
  approveChange,
  closeChange,
} from "../api.js";
import {
  AgentName,
  agentColors,
  Failure,
  reportCaughtError,
  Loading,
} from "../parts.js";
import { actorLabel, firstLine, shortHash } from "../format.js";
import { href, Link, useRouter } from "../router.js";
import {
  changeStatusLabel,
  changeStatusTone,
  relativeTime,
} from "../../shared/presentation.js";
import { RepoNavigation, useRepositoryChrome } from "../repo-navigation.js";
import { Markdown } from "../views.js";
import {
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
} from "@fungi.computer/caps/components/tabs";
import { ChangeFileList } from "./file-list.js";
import { ChecksTab } from "./checks-tab.js";
import { DiffPane } from "./diff-pane.js";
import { MergeBox } from "./merge-box.js";
import { useViewedFiles } from "./use-viewed-files.js";
import type { ChangeDetail } from "../../shared/contract.js";

const emptyFiles: ChangeDetail["diff"]["files"] = [];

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

export function ChangePage({ repo, number }: { repo: string; number: number }) {
  const detail = useChange(repo, number);
  const list = useChanges(repo);
  const graph = useGraph(repo);
  const repoDetail = useRepo(repo);
  const agents = useAgents();
  const colors = useMemo(() => agentColors(agents.data?.agents), [agents.data]);
  const client = useQueryClient();
  const { go } = useRouter();
  const [pending, setPending] = useState<"merge" | "approve" | "close" | null>(
    null,
  );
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
  const changes = list.data?.changes ?? [];
  const index = changes.findIndex(
    (change) => change.repo === repo && change.number === number,
  );
  const previous = index > 0 ? changes[index - 1] : undefined;
  const next = index >= 0 ? changes[index + 1] : undefined;
  const openChangeCount = changes.filter(
    (item) => item.state === "open" || item.state === "merging",
  ).length;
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
  useRepositoryChrome(
    { page: "repo", repo, tab: "changes", ref: null, path: "", file: null },
    repoDetail.data,
  );
  const [frozen, setFrozen] = useState<ChangeDetail | null>(null);
  const [movedHead, setMovedHead] = useState<string | null>(null);
  const [tab, setTab] = useState("files");
  const [selected, setSelected] = useState<string | null>(null);
  const visible = frozen ?? detail.data;
  const viewed = useViewedFiles(
    repo,
    number,
    visible?.change.head ?? "",
    visible?.diff.files ?? emptyFiles,
  );
  const reload = async () => {
    const result = await detail.refetch();
    if (!result.isSuccess) {
      if (result.error) reportCaughtError(result.error);
    } else if (
      movedHead !== null &&
      result.data.change.head === frozen?.change.head
    ) {
      reportCaughtError(
        new Error(
          `Reload still returned ${shortHash(result.data.change.head)} instead of the moved source. Retry Reload before deciding.`,
        ),
      );
    } else {
      setFrozen(null);
      setMovedHead(null);
    }
  };
  const mergeDisabled =
    !visible?.change.mergeable.allowed ||
    pending !== null ||
    movedHead !== null;
  const approveDisabled =
    !visible?.actions.approve.allowed || pending !== null || movedHead !== null;
  const mergeReason =
    movedHead !== null
      ? "Review the new commit first."
      : visible && !visible.change.mergeable.allowed
        ? policyMessage(visible.change.mergeable.reason, visible.change.head)
        : undefined;
  const approveReason =
    visible && !visible.actions.approve.allowed
      ? policyMessage(visible.actions.approve.reason, visible.change.head)
      : undefined;
  const mergeCommit =
    detail.isSuccess && visible?.change.state === "merged"
      ? visible.change.mergedCommit
      : null;
  useChrome("change", {
    crumbs: [{ id: "change", label: `#${String(number)}` }],
    status:
      detail.isSuccess &&
      visible &&
      (visible.change.state === "merged" || visible.change.state === "closed")
        ? [
            {
              id: "change-state",
              label: changeStatusLabel(visible.change.status),
              tone: changeStatusTone[visible.change.status],
            },
          ]
        : [],
    primary:
      mergeCommit !== null
        ? [
            {
              id: "merge-commit",
              label: "View merge commit",
              variant: "outline",
              run: () => {
                go(href({ page: "commit", repo, hash: mergeCommit }));
              },
            },
          ]
        : wide &&
            detail.isSuccess &&
            visible &&
            (visible.change.state === "open" ||
              visible.change.state === "merging")
          ? [
              commandWithHint(
                {
                  id: "approve",
                  label: pending === "approve" ? "Approving…" : "Approve",
                  variant: "outline",
                  disabled: approveDisabled,
                  run: () => {
                    void perform("approve");
                  },
                },
                approveReason,
              ),
              commandWithHint(
                {
                  id: "merge",
                  label: waitingForMerge
                    ? "Merging…"
                    : `Merge into ${visible.change.targetRef}`,
                  variant: "primary",
                  disabled: mergeDisabled,
                  run: () => {
                    void perform("merge");
                  },
                },
                mergeReason,
              ),
            ]
          : [],
    menu:
      detail.isSuccess && visible
        ? [
            ...(visible.change.state === "open"
              ? [
                  {
                    id: "close",
                    label: "Close change",
                    tone: "destructive" as const,
                    disabled:
                      !visible.actions.close.allowed || pending !== null,
                    run: () => {
                      void perform("close");
                    },
                  },
                ]
              : []),
            {
              id: "copy-branch",
              label: "Copy branch name",
              run: () => {
                void navigator.clipboard
                  .writeText(visible.change.sourceRef)
                  .catch(reportCaughtError);
              },
            },
            {
              id: "history",
              label: "Open in History",
              run: () => {
                go(
                  href({
                    page: "repo",
                    repo: visible.change.sourceRepo,
                    tab: "commits",
                    ref: visible.change.sourceRef,
                    path: "",
                    file: null,
                  }),
                );
              },
            },
            ...[previous, next].flatMap((neighbor, position) =>
              neighbor
                ? [
                    {
                      id: position === 0 ? "previous" : "next",
                      label: `${position === 0 ? "Previous" : "Next"} change #${String(neighbor.number)}`,
                      run: () => {
                        go(
                          href({
                            page: "change",
                            repo: neighbor.repo,
                            number: neighbor.number,
                          }),
                        );
                      },
                    },
                  ]
                : [],
            ),
          ]
        : [],
  });
  // Repository reads decorate the persistent header and tabs. Only the
  // Change query gates the review body and its actionable header commands.
  if (detail.isPending || detail.isError)
    return (
      <div className="space-y-3">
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
          changes={openChangeCount}
        />
        <section
          className="change-loading"
          aria-label={`Change #${String(number)}`}
        >
          <h1>
            {repo} · Change #{number}
          </h1>
          {detail.isPending ? (
            <Loading label="Loading change" />
          ) : (
            <Failure
              what="Change"
              error={detail.error}
              retry={() => {
                void detail.refetch();
              }}
            />
          )}
        </section>
      </div>
    );
  const { change, commits, diff, review } = frozen ?? detail.data;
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
        ? "Merge failed: source or target synchronization failed. Retry."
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
                  ? "The Change reopened without a merge, conflict or failure record."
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
      else {
        if (result.kind === "moved" && result.head !== change.head) {
          setFrozen(frozen ?? detail.data);
          setMovedHead(result.head);
        } else reportCaughtError(new Error(message));
      }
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
      reportCaughtError(
        error,
        {
          merge: "The server did not confirm the merge.",
          approve: "The server did not confirm your approval.",
          close: "The server did not confirm that the Change closed.",
        }[action],
      );
    } finally {
      setPending(null);
    }
  };
  const sourceOwner =
    graph.data?.lanes.find(
      (lane) =>
        lane.repo === change.sourceRepo && lane.ref === change.sourceRef,
    )?.owner ?? change.sourceRepo;
  const merged = change.state === "merged";
  const closed = change.state === "closed";
  const currentChecks = review.checks.filter(
    (check) => check.head === change.head,
  );
  const activeFile =
    selected && diff.files.some((file) => file.path === selected)
      ? selected
      : (diff.files[0]?.path ?? null);
  const select = (path: string) => {
    setSelected(path);
    document
      .getElementById(`change-file-${path}`)
      ?.scrollIntoView({ block: "start", behavior: "smooth" });
  };
  const fileList = (
    <ChangeFileList
      files={diff.files}
      selected={activeFile}
      conflicts={
        conflict?.head === change.head && conflict.target === change.target
          ? conflict.paths
          : []
      }
      {...viewed}
      select={select}
    />
  );
  return (
    <div className="change-page">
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
        changes={openChangeCount}
      />
      <header className="change-title-block">
        <div className="change-title-line">
          <h1>{change.title}</h1>
        </div>
        {merged || closed ? (
          <p className="change-meta">
            <AgentName
              name={
                merged
                  ? (change.mergedBy ?? "Unknown person")
                  : (change.closedBy ?? "Unknown person")
              }
              colors={colors}
            />{" "}
            {merged
              ? `merged ${String(commits.length)} commits into ${change.targetRef}`
              : "closed this Change"}
            {merged && change.mergedCommit ? (
              <>
                {" "}
                as <InlineCode>{shortHash(change.mergedCommit)}</InlineCode>
              </>
            ) : null}{" "}
            · {relativeTime(change.updatedAt)}
          </p>
        ) : (
          <p className="change-meta">
            <AgentName name={change.openedBy} colors={colors} /> wants to merge{" "}
            <InlineCode>
              {change.sourceRepo}/{change.sourceRef}
            </InlineCode>{" "}
            into <InlineCode>{change.targetRef}</InlineCode> · {commits.length}{" "}
            commits · {diff.files.length + diff.omittedFiles} files · +
            {diff.additions} −{diff.deletions} · updated{" "}
            {relativeTime(change.updatedAt)} · head{" "}
            <InlineCode>{shortHash(change.head)}</InlineCode>
          </p>
        )}
        {change.body ? (
          <div className="bonsai-change-body">
            <Markdown text={change.body} />
          </div>
        ) : null}
        {displayedOutcome ? <ActionOutcome message={displayedOutcome} /> : null}
      </header>
      <Tabs value={tab} onValueChange={setTab} className="change-tabs">
        <TabsList aria-label="Change review" className="change-tab-list">
          <TabsTrigger value="files">
            Files {diff.files.length + diff.omittedFiles}
          </TabsTrigger>
          <TabsTrigger value="commits">Commits {commits.length}</TabsTrigger>
          <TabsTrigger value="checks">
            Checks {currentChecks.length}
          </TabsTrigger>
        </TabsList>
        <TabsContent value="files">
          <div className="change-review-grid">
            <div className="change-file-sidebar">
              {wide ? (
                fileList
              ) : (
                <details>
                  <summary>
                    Files · {diff.files.length + diff.omittedFiles}
                  </summary>
                  {fileList}
                </details>
              )}
            </div>
            <DiffPane
              files={diff.files}
              selected={activeFile}
              select={select}
            />
            <MergeBox
              actors={agents.data?.agents ?? []}
              detail={frozen ?? detail.data}
              sourceOwner={sourceOwner}
              {...(movedHead
                ? {
                    moved: `Merge stopped: ${change.sourceRepo}/${change.sourceRef} moved to ${shortHash(movedHead)} after you opened it. Review the new commit first.`,
                    reload: () => {
                      void reload();
                    },
                  }
                : {})}
            />
          </div>
          {diff.omittedFiles > 0 ? (
            <p>
              {diff.omittedFiles} {diff.omittedFiles === 1 ? "file" : "files"}{" "}
              omitted from this bounded diff.
            </p>
          ) : null}
        </TabsContent>
        <TabsContent value="commits">
          <DataList density="compact">
            {commits.map(({ commit, agent }) => (
              <DataRow key={commit.hash} className="change-commit-row">
                <Link
                  to={href({
                    page: "commit",
                    repo: change.sourceRepo,
                    hash: commit.hash,
                  })}
                  title={firstLine(commit.message)}
                >
                  {firstLine(commit.message)}
                </Link>
                <span>
                  {actorLabel(
                    agent ?? commit.author.name,
                    colors.get(agent ?? commit.author.name)?.you,
                  )}
                </span>
                <InlineCode>{shortHash(commit.hash)}</InlineCode>
              </DataRow>
            ))}
          </DataList>
        </TabsContent>
        <TabsContent value="checks" forceMount>
          <ChecksTab detail={frozen ?? detail.data} active={tab === "checks"} />
        </TabsContent>
      </Tabs>
      {!wide && !merged && !closed ? (
        <div className="change-phone-actions" aria-label="Review actions">
          <Button
            size="sm"
            variant="outline"
            disabled={approveDisabled}
            title={approveReason}
            style={approveReason ? { pointerEvents: "auto" } : undefined}
            onClick={() => {
              void perform("approve");
            }}
          >
            {pending === "approve" ? "Approving…" : "Approve"}
          </Button>
          <Button
            size="sm"
            variant="primary"
            disabled={mergeDisabled}
            title={mergeReason}
            style={mergeReason ? { pointerEvents: "auto" } : undefined}
            onClick={() => {
              void perform("merge");
            }}
          >
            {waitingForMerge ? "Merging…" : `Merge into ${change.targetRef}`}
          </Button>
        </div>
      ) : null}
    </div>
  );
}

/** A background merge failure is announced once, without an inline error block. */
function ActionOutcome({ message }: { message: string }) {
  const failed =
    message !== "Merging…" &&
    !message.startsWith("Merged as") &&
    !message.startsWith("Approved") &&
    message !== "Change closed.";
  useEffect(() => {
    if (failed) reportCaughtError(new Error(message));
  }, [message, failed]);
  return failed ? null : <p role="status">{message}</p>;
}

function commandWithHint(
  command: ChromeCommand,
  hint: string | undefined,
): ChromeCommand {
  return hint === undefined ? command : { ...command, hint };
}
