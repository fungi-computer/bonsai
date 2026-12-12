import { useMemo } from "react";
import { useChrome } from "@fungi.computer/agar/react";
import { Card } from "@fungi.computer/caps/components/card";
import { relativeTime } from "../shared/presentation.js";
import { useAgents, useCommit, useChanges, useRepo } from "./api.js";
import { agentColors, AgentName, Failure, Loading } from "./parts.js";
import { actorLabel, shortHash } from "./format.js";
import { RepoNavigation, useRepositoryChrome } from "./repo-navigation.js";
import { DiffView } from "./views.js";
import { href, Link, type Route } from "./router.js";
function CommitReadState({
  repo,
  hash,
  pending,
  error,
  retry,
}: {
  repo: string;
  hash: string;
  pending: boolean;
  error: unknown;
  retry: () => void;
}) {
  return (
    <div className="space-y-3">
      <Card variant="outline" className="space-y-3 p-3">
        <h1 className="caps-card-title">
          {repo} · Commit {shortHash(hash)}
        </h1>
        {pending ? (
          <Loading label="Loading commit" />
        ) : (
          <Failure what="Commit" error={error} retry={retry} />
        )}
      </Card>
    </div>
  );
}

/** The route owns chrome; a History preview reuses only the commit content. */
export function CommitPage({ repo, hash }: { repo: string; hash: string }) {
  const family = repo.split("--")[0] ?? repo;
  const repository = useRepo(family);
  const route: Extract<Route, { page: "repo" }> = {
    page: "repo",
    repo: family,
    tab: "commits",
    ref: null,
    path: "",
    file: null,
  };
  useRepositoryChrome(
    route,
    repository.data,
    repo === family ? undefined : repo,
  );
  useChrome("commit", { crumbs: [{ id: "commit", label: shortHash(hash) }] });
  return (
    <div className="bonsai-repo">
      <RepoNavigation
        detail={repository.data}
        route={route}
        changes={repository.data?.repo.openChanges ?? 0}
      />
      <CommitContent repo={repo} hash={hash} />
    </div>
  );
}

export function CommitContent({
  repo,
  hash,
  preview = false,
}: {
  repo: string;
  hash: string;
  preview?: boolean;
}) {
  const detail = useCommit(repo, hash);
  const changes = useChanges(repo.split("--")[0] ?? repo);
  const openChange = changes.data?.changes.find(
    (change) =>
      change.sourceRepo === repo &&
      change.head === hash &&
      change.state === "open",
  );
  const agents = useAgents();
  const colors = useMemo(() => agentColors(agents.data?.agents), [agents.data]);
  if (detail.isPending || detail.isError)
    return (
      <CommitReadState
        repo={repo}
        hash={hash}
        pending={detail.isPending}
        error={detail.error}
        retry={() => {
          void detail.refetch();
        }}
      />
    );
  const { commit, agent, diff } = detail.data;
  const [title = "", ...rest] = commit.message.trim().split("\n");
  return (
    <div className="bonsai-commit">
      <header className="bonsai-commit-head">
        <h1 className="caps-card-title">{title}</h1>
        {rest.join("\n").trim() ? (
          <pre className="bonsai-commit-body">{rest.join("\n").trim()}</pre>
        ) : null}
        <p className="bonsai-commit-meta">
          <span>
            {agent ? (
              <AgentName name={agent} colors={colors} />
            ) : (
              actorLabel(
                commit.author.name,
                colors.get(commit.author.name)?.you,
              )
            )}
            <span className="text-sm text-[var(--stipe-fg-muted)] bonsai-muted">
              {" "}
              committed {relativeTime(commit.committedAt * 1000)}
            </span>
          </span>
          <code className="font-mono text-sm text-[var(--stipe-fg-muted)] bonsai-hash">
            {shortHash(commit.hash)}
          </code>
          {commit.parents[0] ? (
            <span className="text-sm text-[var(--stipe-fg-muted)] bonsai-muted">
              parent{" "}
              <Link
                to={href({ page: "commit", repo, hash: commit.parents[0] })}
              >
                <code>{shortHash(commit.parents[0])}</code>
              </Link>
            </span>
          ) : null}
        </p>
        <p className="bonsai-diff-summary">
          <span>
            {diff.files.length + diff.omittedFiles}{" "}
            {diff.files.length + diff.omittedFiles === 1 ? "file" : "files"}{" "}
            changed
          </span>
          <span className="font-mono text-success bonsai-add">
            +{diff.additions}
          </span>
          <span className="font-mono text-error bonsai-remove">
            −{diff.deletions}
          </span>
        </p>
      </header>
      {openChange ? (
        <Link
          to={href({
            page: "change",
            repo: openChange.repo,
            number: openChange.number,
          })}
        >
          Open Change ›
        </Link>
      ) : null}
      {diff.files.map((file) => (
        <DiffView
          key={file.path}
          file={file}
          contextLines={preview ? 0 : undefined}
        />
      ))}
      {diff.omittedFiles > 0 ? (
        <p className="text-sm text-[var(--stipe-fg-muted)] bonsai-muted">
          {diff.omittedFiles} more files not shown.
        </p>
      ) : null}
    </div>
  );
}
