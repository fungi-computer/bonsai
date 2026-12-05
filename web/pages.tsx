import { HistoryTab } from "./history-tab.js";
import { RepoToolbar } from "./repo-toolbar.js";
import { EmptyState } from "@fungi.computer/caps/blocks/empty-state";
import { CodeTab } from "./code-tab.js";
import { Card } from "@fungi.computer/caps/components/card";
import { ActivityTab } from "./activity-tab.js";
import { ChangeGroups } from "./change-rows.js";
import { RepoNavigation, useRepositoryChrome } from "./repo-navigation.js";
import { RepoSettings } from "./repo-settings.js";
/** Bonsai's pages: the repository list, a repository, and a commit. */
import { GitPullRequest } from "lucide-react";
import { useMemo } from "react";
import { useAgents, useRepo, useChanges, type LiveState } from "./api.js";
import { agentColors, Failure, Loading, type AgentColors } from "./parts.js";
import { type Route } from "./router.js";
import { IssuesPanel } from "./issues-panel.js";

function useColors(): AgentColors {
  const agents = useAgents();
  return useMemo(() => agentColors(agents.data?.agents), [agents.data]);
}

export type RepoRoute = Extract<Route, { page: "repo" }>;

function ChangesTab({ repo, colors }: { repo: string; colors: AgentColors }) {
  const changes = useChanges(repo);
  if (changes.isPending) return <Loading label="Loading changes" />;
  if (changes.isError)
    return (
      <Failure
        error={changes.error}
        retry={() => {
          void changes.refetch();
        }}
      />
    );
  if (changes.data.changes.length === 0)
    return (
      <EmptyState
        variant="panel"
        className="mx-auto w-full max-w-[26rem]"
        visual={<GitPullRequest aria-hidden="true" />}
        title="No changes yet"
        description="A change appears when an AI helper finishes work in its own working copy. You review it here, then combine it into main."
      />
    );
  return (
    <Card variant="outline" density="compact" data-tile="changes">
      <div className="min-w-0 p-3">
        <ChangeGroups changes={changes.data.changes} colors={colors} />
      </div>
    </Card>
  );
}

export function RepoPage({
  route,
  live,
}: {
  route: RepoRoute;
  live: LiveState;
}) {
  if (route.tab === "settings")
    return <RepoSettings key={route.repo} repo={route.repo} />;
  return <RepoContent route={route} live={live} />;
}

function RepoContent({ route, live }: { route: RepoRoute; live: LiveState }) {
  const detail = useRepo(route.repo);
  useRepositoryChrome(route, detail.data);
  const family = route.repo.split("--")[0] ?? route.repo;
  const changeList = useChanges(family);
  const openChanges =
    changeList.data?.changes.filter(
      (item) => item.state === "open" || item.state === "merging",
    ).length ?? 0;
  const colors = useColors();
  if (detail.isPending || detail.isError)
    return (
      <div className="bonsai-repo">
        <RepoNavigation
          detail={detail.data}
          route={route}
          changes={openChanges}
        />
        <Card variant="outline" className="space-y-3 p-3">
          <h1 className="caps-card-title">{route.repo}</h1>
          {detail.isPending ? (
            <Loading label="Loading repository" />
          ) : (
            <Failure
              error={detail.error}
              retry={() => {
                void detail.refetch();
              }}
            />
          )}
        </Card>
      </div>
    );
  const tab = route.tab;
  return (
    <div className="bonsai-repo">
      <RepoNavigation
        detail={detail.data}
        route={route}
        changes={openChanges}
      />
      <div className="min-w-0">
        <section className="bonsai-main">
          {tab === "code" ? (
            <>
              <RepoToolbar route={route} detail={detail.data} />
              <CodeTab route={route} detail={detail.data} colors={colors} />
            </>
          ) : null}
          {tab === "commits" ? (
            <>
              <RepoToolbar route={route} detail={detail.data} />
              <HistoryTab route={route} detail={detail.data} colors={colors} />
            </>
          ) : null}
          {tab === "activity" ? (
            <>
              <ActivityTab
                route={route}
                detail={detail.data}
                colors={colors}
                live={live}
              />
            </>
          ) : null}
          {tab === "changes" ? (
            <>
              <ChangesTab repo={route.repo} colors={colors} />
            </>
          ) : null}
          {tab === "issues" ? (
            <>
              <IssuesPanel
                repo={route.repo}
                refName={route.ref ?? detail.data.defaultBranch}
                open={route.file}
              />
            </>
          ) : null}
        </section>
      </div>
    </div>
  );
}
