import { FileText } from "lucide-react";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@fungi.computer/caps/components/button";
import { editInFilesEditor } from "./transport.js";
/**
 * Issues as files: Markdown tickets under issues/ in the repository, checked
 * by the shared issue validator, with the unblocked frontier first.
 */
import {
  DataList,
  DataListHeading,
  DataRow,
} from "@fungi.computer/caps/components/data-list";
import { Status } from "@fungi.computer/caps/components/status";
import { EmptyState } from "@fungi.computer/caps/blocks/empty-state";
import {
  inspectIssueTree,
  isTerminalIssueStatus,
  type IssueFrontmatter,
  type IssueIndexRecord,
  type IssueStatus,
} from "@fungi.computer/issues";
import { useMemo, useState } from "react";
import { firstIssuePath, writeFirstIssue } from "./first-issue.js";
import { useFile, useFilesEditor, useIssueFiles } from "./api.js";
import {
  Failure,
  Loading,
  reportCaughtError,
  useReadFailure,
} from "./parts.js";
import "./issues-panel.css";
import { href, Link } from "./router.js";
import { Markdown } from "./views.js";

const statusLabel = {
  "needs-triage": "triage",
  "needs-info": "needs info",
  "ready-for-agent": "ready · agent",
  "ready-for-human": "ready · person",
  "in-progress": "in progress",
  resolved: "resolved",
  wontfix: "won't fix",
} satisfies Record<IssueStatus, string>;

const priorityLabel = {
  p0: "urgent",
  p1: "high",
  p2: "normal",
  p3: "low",
} satisfies Record<IssueFrontmatter["priority"], string>;

function done(issue: IssueIndexRecord): boolean {
  return isTerminalIssueStatus(issue.status);
}

/** Only unsettled prerequisites block work; keep missing IDs readable. */
function openBlockers(
  issue: IssueIndexRecord,
  records: readonly IssueIndexRecord[],
): string[] {
  return issue.blocked_by.flatMap((id) => {
    const blocker = records.find((record) => record.id === id);
    return blocker && done(blocker) ? [] : [blocker?.title ?? id];
  });
}

function IssueRow({
  repo,
  refName,
  issue,
  records,
  selected,
}: {
  repo: string;
  refName: string;
  issue: IssueIndexRecord;
  records: readonly IssueIndexRecord[];
  selected: boolean;
}) {
  const blockers = openBlockers(issue, records);
  return (
    <DataRow
      className="bonsai-issue-row"
      data-selected={selected}
      data-done={done(issue)}
    >
      <Link
        to={href({
          page: "repo",
          repo,
          tab: "issues",
          ref: refName,
          path: "",
          file: issue.path,
        })}
        aria-current={selected ? "page" : undefined}
        title={issue.title}
      >
        <span className="bonsai-issue-title">{issue.title}</span>
        {done(issue) ? null : (
          <span className="bonsai-issue-row-fact" title={blockers.join(", ")}>
            {issue.blocked
              ? `blocked by ${blockers.join(", ")}`
              : priorityLabel[issue.priority]}
          </span>
        )}
      </Link>
    </DataRow>
  );
}

export function IssuesPanel({
  repo,
  refName,
  open,
}: {
  repo: string;
  refName: string;
  open: string | null;
}) {
  const client = useQueryClient();
  const editor = useFilesEditor();
  const [creating, setCreating] = useState(false);
  const files = useIssueFiles(repo, refName);
  const firstPath = firstIssuePath.slice("issues/".length);
  const first = useFile(repo, refName, firstIssuePath);
  useReadFailure(
    "Issue files",
    files.data === undefined ? null : files.error,
    files.refetch,
  );
  useReadFailure(
    "Issues",
    first.data === undefined ? null : first.error,
    first.refetch,
  );
  const saved = first.data?.pending;
  const pending = saved?.state !== "synced" ? saved : undefined;
  const visibleFiles = useMemo(() => {
    const result = { ...files.data?.files };
    if (
      saved &&
      (saved.state !== "synced" || result[firstPath] === undefined)
    ) {
      result[firstPath] = saved.text;
    }
    return result;
  }, [files.data, firstPath, saved]);
  const report = useMemo(() => inspectIssueTree(visibleFiles), [visibleFiles]);
  const openEditor = () => {
    void editInFilesEditor(repo, refName, firstIssuePath).catch(
      reportCaughtError,
    );
  };
  const createIssue = () => {
    setCreating(true);
    void writeFirstIssue(repo, refName)
      .catch(reportCaughtError)
      .finally(() => {
        setCreating(false);
        void client.invalidateQueries({
          queryKey: ["blob", repo, refName, firstIssuePath],
        });
        void files.refetch();
      });
  };
  const pendingNotice = pending ? (
    <div className="flex flex-wrap items-center gap-2 mb-4">
      <Status
        glyph="dot"
        tone={pending.state === "pending" ? "info" : "warning"}
        label={
          pending.state === "pending"
            ? "Saving to the project…"
            : pending.state === "conflict"
              ? "Not saved · someone changed this file"
              : "Not saved to the project"
        }
      />
      {editor.data ? (
        <Button size="sm" variant="outline" onClick={openEditor}>
          Open saved issue in {editor.data.displayName ?? "editor"}
        </Button>
      ) : null}
    </div>
  ) : null;
  if (files.isPending)
    return (
      <section aria-label="Issues" className="bonsai-issues-state">
        <Loading label="Loading issues" />
      </section>
    );
  if (files.isError && files.data === undefined)
    return (
      <section aria-label="Issues" className="bonsai-issues-state">
        <Failure
          what="Issue files"
          error={files.error}
          retry={() => {
            void files.refetch();
          }}
        />
      </section>
    );
  if (first.isError && first.data === undefined)
    return (
      <section aria-label="Issues" className="bonsai-issues-state">
        <Failure
          what="Issues"
          error={first.error}
          retry={() => void first.refetch()}
        />
      </section>
    );
  if (first.isPending)
    return (
      <section aria-label="Issues" className="bonsai-issues-state">
        <Loading label="Checking saved issues" />
      </section>
    );
  if (Object.keys(visibleFiles).length === 0)
    return (
      <div className="flex min-h-[20rem] flex-col">
        <EmptyState
          variant="list"
          headingLevel={3}
          title="No issues yet"
          description={
            editor.data
              ? "Issues are Markdown files that track the work on this repository."
              : "Issues are Markdown files. Writing one needs an editor, which is not available here."
          }
          actionList={[
            {
              label: "Write the first issue",
              icon: <FileText />,
              pending: creating,
              disabled: !editor.data,
              onSelect: createIssue,
            },
          ]}
        />
      </div>
    );
  const groups = [
    {
      title: "Unblocked",
      records: report.records.filter((issue) => !done(issue) && !issue.blocked),
    },
    {
      title: "Blocked",
      records: report.records.filter((issue) => !done(issue) && issue.blocked),
    },
    { title: "Done", records: report.records.filter(done) },
  ];
  const selectedPath =
    open ??
    groups.flatMap((group) => group.records)[0]?.path ??
    Object.keys(visibleFiles)[0];
  const selected = report.records.find((issue) => issue.path === selectedPath);
  const opened =
    selectedPath === undefined ? undefined : visibleFiles[selectedPath];
  const dependents = selected
    ? report.records.filter(
        (issue) => !done(issue) && issue.blocked_by.includes(selected.id),
      )
    : [];
  const facts = selected ? (
    <p className="bonsai-issue-facts">
      {priorityLabel[selected.priority]} · {statusLabel[selected.status]}
      {selected.assignee ? ` · ${selected.assignee}` : ""}
      {selected.blocked
        ? ` · blocked by ${openBlockers(selected, report.records).join(", ")}`
        : ""}
      {dependents.length > 0
        ? ` · blocks ${dependents.map((issue) => issue.title).join(", ")}`
        : ""}
    </p>
  ) : null;
  return (
    <section aria-label="Issues" className="bonsai-issues">
      <nav aria-label="Issue list" className="bonsai-issues-list">
        {groups
          .filter((group) => group.records.length > 0)
          .map((group) => (
            <section key={group.title}>
              <DataListHeading level={3}>
                {group.title}{" "}
                <span className="bonsai-issue-group-count">
                  {group.records.length}
                </span>
              </DataListHeading>
              <DataList density="compact">
                {group.records.map((issue) => (
                  <IssueRow
                    key={issue.id}
                    repo={repo}
                    refName={refName}
                    issue={issue}
                    records={report.records}
                    selected={issue.path === selectedPath}
                  />
                ))}
              </DataList>
            </section>
          ))}
        {report.records.length === 0 ? (
          <DataList density="compact">
            {Object.keys(visibleFiles).map((path) => (
              <DataRow className="bonsai-issue-row" key={path}>
                <Link
                  to={href({
                    page: "repo",
                    repo,
                    tab: "issues",
                    ref: refName,
                    path: "",
                    file: path,
                  })}
                  aria-current={path === selectedPath ? "page" : undefined}
                >
                  {path}
                </Link>
              </DataRow>
            ))}
          </DataList>
        ) : null}
      </nav>
      <article aria-label="Selected issue" className="bonsai-issue-detail">
        {pendingNotice}
        {selectedPath ? (
          <div className="bonsai-issue-toolbar">
            <code title={`issues/${selectedPath}`}>issues/{selectedPath}</code>
            <Button asChild size="sm" variant="outline">
              <Link
                to={href({
                  page: "repo",
                  repo,
                  tab: "code",
                  ref: refName,
                  path: "",
                  file: `issues/${selectedPath}`,
                })}
              >
                Open in Code
              </Link>
            </Button>
          </div>
        ) : null}
        {opened === undefined ? (
          <EmptyState
            variant="quiet"
            title="Issue file not found"
            description="Choose an issue from the list."
          />
        ) : (
          <Markdown text={opened} afterFirstHeading={facts} />
        )}
        {report.status === "fail" ? (
          <section
            className="bonsai-issue-diagnostics"
            aria-label="Issue file diagnostics"
          >
            <DataListHeading level={3}>Issue files need fixing</DataListHeading>
            {report.diagnostics.slice(0, 12).map((diagnostic, index) => (
              <p key={`${diagnostic.path}:${String(index)}`}>
                <code>{diagnostic.path}</code> {diagnostic.detail}
              </p>
            ))}
          </section>
        ) : null}
      </article>
    </section>
  );
}
