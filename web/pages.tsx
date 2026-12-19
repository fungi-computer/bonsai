import { HistoryTab } from "./history-tab.js";
import { RepoToolbar } from "./repo-toolbar.js";
import { CodeTab } from "./code-tab.js";
import { Card } from "@fungi.computer/caps/components/card";
import { ActivityTab } from "./activity-tab.js";
import { ChangesTab } from "./changes-tab.js";
import { RepoNavigation, useRepositoryChrome } from "./repo-navigation.js";
import { RepoSettings } from "./repo-settings.js";
/** Bonsai's pages: the repository list, a repository, and a commit. */
import { useMemo } from "react";
import { useAgents, useRepo, useChangeCounts, type LiveState } from "./api.js";
import { agentColors, Failure, Loading, type AgentColors } from "./parts.js";
import { type Route } from "./router.js";
import { IssuesPanel } from "./issues-panel.js";

function useColors(): AgentColors {
  const agents = useAgents();
  return useMemo(() => agentColors(agents.data?.agents), [agents.data]);
}

export type RepoRoute = Extract<Route, { page: "repo" }>;

export function pageShell(route: Route) {
  const fullHeight =
    route.page === "repo" &&
    (route.tab === "issues" || route.tab === "commits");
  return fullHeight
    ? "caps-app-canvas bonsai-shell bonsai-full-height-tab"
    : "caps-app-canvas bonsai-shell";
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
  const counts = useChangeCounts(family);
  const openChanges = (counts.data?.open ?? 0) + (counts.data?.merging ?? 0);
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
              what="Page"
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
