import { Sigil } from "@fungi.computer/sigils";
import { RotateCcw } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { EmptyState } from "@fungi.computer/caps/blocks/empty-state";
import { SearchInput } from "@fungi.computer/caps/components/input";
import { Button } from "@fungi.computer/caps/components/button";
import {
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
} from "@fungi.computer/caps/components/tabs";
import { AppToolbar } from "@fungi.computer/caps/blocks/app-toolbar";
import type { RepoDetail } from "../shared/contract.js";
import { useGraph, useAgents, useCommitPages } from "./api.js";
import { Failure, Loading, useReadFailure, type AgentColors } from "./parts.js";
import { CommitTree, verticalHistory } from "./commit-tree.js";
import { CommitContent } from "./commit-page.js";
import { shortHash } from "./format.js";
import { href, Link, useRouter, type Route } from "./router.js";
import "./history-tab.css";
export function HistoryTab({
  route,
  detail,
  colors,
}: {
  route: Extract<Route, { page: "repo" }>;
  detail: RepoDetail;
  colors: AgentColors;
}) {
  const graph = useGraph(detail.repo.parent ?? route.repo);
  const actors = useAgents();
  const { go } = useRouter();
  const [filter, setFilter] = useState("all");
  const [search, setSearch] = useState("");
  const query = search.trim().toLowerCase();
  const [selected, setSelected] = useState<string | undefined>(route.commit);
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
  useEffect(() => {
    setSelected(route.commit);
  }, [route.commit]);
  const selectedRef =
    route.ref ?? (detail.repo.parent === null ? null : detail.defaultBranch);
  const pages = useCommitPages(
    route.repo,
    selectedRef ?? detail.defaultBranch,
    !detail.empty,
  );
  const history = useMemo(() => {
    const lane = graph.data?.lanes.find(
      (item) =>
        item.repo === route.repo &&
        item.ref === (selectedRef ?? detail.defaultBranch),
    );
    const combined = new Map(
      (graph.data?.nodes ?? []).map((node) => [node.hash, node]),
    );
    for (const page of pages.data?.pages ?? [])
      for (const { commit, agent } of page.commits) {
        if (!combined.has(commit.hash))
          combined.set(commit.hash, {
            hash: commit.hash,
            parents: commit.parents,
            message: commit.message.split("\n")[0] ?? "",
            author: commit.author.name,
            agent,
            origin: route.repo,
            committedAt: commit.committedAt,
            lanes: lane ? [lane.id] : [],
          });
      }
    return verticalHistory({
      lanes: graph.data?.lanes ?? [],
      nodes: [...combined.values()],
    })
      .order.map(({ node }) => node)
      .filter(
        (node) =>
          selectedRef === null ||
          (lane !== undefined && node.lanes.includes(lane.id)),
      );
  }, [graph.data, pages.data, route.repo, selectedRef, detail.defaultBranch]);
  const nodes = useMemo(
    () =>
      history.filter(
        (node) =>
          (filter === "all" ||
            actors.data?.agents.find(
              (actor) => actor.id === (node.agent ?? node.author),
            )?.kind === filter) &&
          [node.message, node.hash, node.author, node.agent ?? ""].some(
            (value) => value.toLowerCase().includes(query),
          ),
      ),
    [history, filter, actors.data, query],
  );
  // A link can name a commit older than the pages read so far. It is shown
  // itself, never the newest one in its place.
  const beyond =
    selected !== undefined && !history.some((node) => node.hash === selected)
      ? selected
      : null;
  const current =
    beyond === null
      ? (nodes.find((node) => node.hash === selected) ?? nodes[0])
      : undefined;
  const shownCommit =
    beyond === null
      ? current && { repo: current.origin ?? route.repo, hash: current.hash }
      : { repo: route.repo, hash: beyond };
  const open = (node: (typeof nodes)[number]) => {
    if (wide) setSelected(node.hash);
    else
      go(
        href({
          page: "commit",
          repo: node.origin ?? route.repo,
          hash: node.hash,
        }),
      );
  };
  useEffect(() => {
    const keydown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        (event.target instanceof HTMLElement &&
          event.target.closest(
            "input,textarea,select,[contenteditable=true],[role=tab]",
          ))
      )
        return;
      const index = nodes.findIndex((node) => node.hash === current?.hash);
      if (event.key === "j" || event.key === "k") {
        const next =
          nodes[
            Math.max(
              0,
              Math.min(nodes.length - 1, index + (event.key === "j" ? 1 : -1)),
            )
          ];
        if (next) {
          event.preventDefault();
          setSelected(next.hash);
        }
      } else if (
        event.key === "Enter" &&
        current &&
        !(
          event.target instanceof HTMLElement &&
          event.target.closest("a,button")
        )
      ) {
        event.preventDefault();
        go(
          href({
            page: "commit",
            repo: current.origin ?? route.repo,
            hash: current.hash,
          }),
        );
      }
    };
    document.addEventListener("keydown", keydown);
    return () => {
      document.removeEventListener("keydown", keydown);
    };
  }, [nodes, current, go, route.repo]);
  useReadFailure(
    "History graph",
    graph.data === undefined ? null : graph.error,
    graph.refetch,
  );
  useReadFailure(
    "History actors",
    actors.data === undefined ? null : actors.error,
    actors.refetch,
  );
  useReadFailure(
    "History pages",
    pages.data === undefined ? null : pages.error,
    pages.refetch,
  );
  if (detail.empty)
    return (
      <div className="flex-1">
        <EmptyState
          variant="list"
          visual={<Sigil name="bonsai" size={20} />}
          title="No commits yet"
          description="Push your first commit to start this history."
        />
      </div>
    );
  if (graph.isPending || actors.isPending)
    return <Loading label="Loading history" />;
  if (graph.isError && graph.data === undefined)
    return (
      <Failure
        what="History graph"
        error={graph.error}
        retry={() => {
          void graph.refetch();
        }}
      />
    );
  if (actors.isError && actors.data === undefined)
    return (
      <Failure
        what="History actors"
        error={actors.error}
        retry={() => {
          void actors.refetch();
        }}
      />
    );
  const shown = { ...graph.data, nodes };
  return (
    <div
      className={
        shownCommit
          ? "bonsai-history-tab grid items-start gap-3 lg:grid-cols-[55fr_45fr]"
          : "bonsai-history-tab flex flex-1 flex-col"
      }
    >
      <section
        data-tile="history"
        className="bonsai-history-list flex min-w-0 flex-1 flex-col"
      >
        <Tabs
          className="flex min-h-0 flex-1 flex-col"
          value={filter}
          onValueChange={setFilter}
        >
          <AppToolbar
            start={
              <SearchInput
                aria-label="Filter commits"
                placeholder="Filter commits"
                value={search}
                onChange={(event) => {
                  setSearch(event.currentTarget.value);
                }}
              />
            }
            end={
              <TabsList variant="bordered" aria-label="Commit authors">
                <TabsTrigger value="all">All</TabsTrigger>
                <TabsTrigger value="agent">Agents</TabsTrigger>
                <TabsTrigger value="human">People</TabsTrigger>
              </TabsList>
            }
          />
          <TabsContent
            className="!mt-0 flex min-h-0 flex-1 flex-col"
            value={filter}
            data-chrome-content
          >
            {beyond === null || pages.isPending ? null : (
              <p className="my-2 text-xs text-[var(--stipe-fg-muted)]">
                <Link
                  className="underline"
                  to={href({ page: "commit", repo: route.repo, hash: beyond })}
                >
                  Commit <code>{shortHash(beyond)}</code>
                </Link>{" "}
                is not in the list below yet.
              </p>
            )}
            {nodes.length === 0 ? (
              <div className="flex-1">
                <EmptyState
                  variant="list"
                  visual={<Sigil name="bonsai" size={20} />}
                  title="No matching commits"
                  description="Try another search or author filter."
                  actionList={[
                    {
                      label: "Show all history",
                      icon: <RotateCcw />,
                      onSelect: () => {
                        setFilter("all");
                        setSearch("");
                      },
                    },
                  ]}
                />
              </div>
            ) : (
              <CommitTree
                compact={!wide}
                graph={shown}
                colors={colors}
                selected={current?.hash}
                onSelect={open}
              />
            )}
            {pages.isError && pages.data === undefined ? (
              <Failure
                what="History pages"
                error={pages.error}
                retry={() => {
                  void pages.refetch();
                }}
              />
            ) : null}
            <p className="my-2 text-xs text-[var(--stipe-fg-muted)]">
              Showing {nodes.length} of {history.length} loaded commits
            </p>
            {pages.hasNextPage ? (
              <Button
                size="sm"
                variant="outline"
                disabled={pages.isFetchingNextPage}
                onClick={() => {
                  void pages.fetchNextPage();
                }}
              >
                {pages.isFetchingNextPage ? "Loading…" : "Load older commits"}
              </Button>
            ) : null}
          </TabsContent>
        </Tabs>
      </section>
      {wide && shownCommit ? (
        <div className="sticky top-3 min-w-0">
          <CommitContent {...shownCommit} preview />
        </div>
      ) : null}
    </div>
  );
}
