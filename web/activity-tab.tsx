import {
  DataList,
  DataListHeading,
  DataRow,
} from "@fungi.computer/caps/components/data-list";
import { EmptyState } from "@fungi.computer/caps/blocks/empty-state";
import type { RepoDetail } from "../shared/contract.js";
import {
  useGraph,
  useAgents,
  useEvents,
  useChanges,
  type LiveState,
} from "./api.js";
import { NetworkGraph } from "./network-graph.js";
import {
  ActivityFeed,
  AgentName,
  Failure,
  useReadFailure,
  Loading,
  type AgentColors,
} from "./parts.js";
import { WorkingNow } from "./working-now.js";
import { relativeTime } from "../shared/presentation.js";
import { href, useRouter, type Route } from "./router.js";
import "./activity-tab.css";

export function ActivityTab({
  route,
  detail,
  colors,
  live,
}: {
  route: Extract<Route, { page: "repo" }>;
  detail: RepoDetail;
  colors: AgentColors;
  live: LiveState;
}) {
  const { go } = useRouter();
  const family = detail.repo.parent ?? route.repo;
  const graph = useGraph(family, !detail.empty);
  const actors = useAgents();
  const events = useEvents(family);
  const changes = useChanges(family);
  useReadFailure(
    "Activity graph",
    graph.data === undefined ? null : graph.error,
    graph.refetch,
  );
  useReadFailure(
    "Activity",
    events.data === undefined ? null : events.error,
    events.refetch,
  );
  useReadFailure(
    "Activity actors",
    actors.data === undefined ? null : actors.error,
    actors.refetch,
  );
  const activity = events.data?.events ?? [];
  const recentHeads = new Set(
    activity
      .filter(
        (event) =>
          event.type === "push" && event.at >= Date.now() - 15 * 60_000,
      )
      .flatMap((event) =>
        event.type === "push"
          ? event.data.updates.map((update) => update.after)
          : [],
      ),
  );
  return (
    <div className="bonsai-activity">
      <section aria-label="Network" data-tile="network">
        <DataListHeading>Network</DataListHeading>
        {detail.empty ? (
          <EmptyState
            variant="quiet"
            title="No commits yet"
            description="Push a commit to start the network."
          />
        ) : graph.isPending ? (
          <Loading label="Loading network" />
        ) : graph.isError && graph.data === undefined ? (
          <Failure
            what="Activity graph"
            error={graph.error}
            retry={() => {
              void graph.refetch();
            }}
          />
        ) : (
          <NetworkGraph
            graph={graph.data}
            colors={colors}
            fresh={recentHeads}
            laneDetails={
              new Map(
                (changes.data?.changes ?? []).map((change) => [
                  change.sourceRepo,
                  `${String(change.ahead)} ahead · ${String(change.behind)} behind`,
                ]),
              )
            }
            onLaneSelect={(lane) => {
              const change = changes.data?.changes.find(
                (item) =>
                  item.sourceRepo === lane.repo &&
                  item.sourceRef === lane.ref &&
                  item.state === "open",
              );
              if (change)
                go(
                  href({
                    page: "change",
                    repo: change.repo,
                    number: change.number,
                  }),
                );
              else
                go(
                  href({
                    ...route,
                    repo: lane.repo,
                    tab: "commits",
                    ref: lane.ref,
                    file: null,
                  }),
                );
            }}
            onSelect={(node) => {
              go(
                href({
                  ...route,
                  repo: family,
                  tab: "commits",
                  ref: null,
                  commit: node.hash,
                }),
              );
            }}
          />
        )}
      </section>
      <section aria-label="Working now">
        <DataListHeading>Working now</DataListHeading>
        <WorkingNow events={activity} colors={colors} />
      </section>
      <section aria-label="Recent activity">
        <DataListHeading>Recent activity</DataListHeading>
        {events.isPending ? (
          <Loading label="Loading activity" />
        ) : events.isError && events.data === undefined ? (
          <Failure
            what="Activity events"
            error={events.error}
            retry={() => {
              void events.refetch();
            }}
          />
        ) : activity.length === 0 ? (
          <p>No activity yet.</p>
        ) : (
          <ActivityFeed events={activity} colors={colors} fresh={live.fresh} />
        )}
      </section>
      <section aria-label="People">
        <DataListHeading aside="In the loaded history">People</DataListHeading>
        {actors.isPending ? (
          <Loading label="Loading people" />
        ) : actors.isError && actors.data === undefined ? (
          <Failure
            what="Activity actors"
            error={actors.error}
            retry={() => {
              void actors.refetch();
            }}
          />
        ) : (
          <DataList density="compact">
            {actors.data.agents.map((actor) => {
              const commits =
                graph.data?.nodes.filter(
                  (node) => (node.agent ?? node.author) === actor.id,
                ) ?? [];
              if (commits.length === 0) return null;
              const latest =
                Math.max(...commits.map((node) => node.committedAt)) * 1000;
              return (
                <DataRow key={actor.id} className="bonsai-activity-person">
                  <AgentName name={actor.id} colors={colors} />
                  <span>{actor.kind === "human" ? "Person" : "Agent"}</span>
                  <span>{commits.length} commits</span>
                  <time>{relativeTime(latest)}</time>
                </DataRow>
              );
            })}
          </DataList>
        )}
      </section>
    </div>
  );
}
