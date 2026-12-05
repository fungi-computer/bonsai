import { useState } from "react";
import {
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
} from "@fungi.computer/caps/components/tabs";
import { Input } from "@fungi.computer/caps/components/input";
import { Button } from "@fungi.computer/caps/components/button";
import { EmptyState } from "@fungi.computer/caps/blocks/empty-state";
import { useChangePages } from "./api.js";
import { ChangeRows } from "./change-rows.js";
import { Failure, Loading, type AgentColors } from "./parts.js";
import "./changes-tab.css";

const states = ["open", "merged", "closed"] as const;
type ListState = (typeof states)[number];

export function ChangesTab({
  repo,
  colors,
}: {
  repo: string;
  colors: AgentColors;
}) {
  const [state, setState] = useState<ListState>("open");
  const [filter, setFilter] = useState("");
  const queries = {
    open: useChangePages(repo, "open"),
    merged: useChangePages(repo, "merged"),
    closed: useChangePages(repo, "closed"),
  };
  const query = queries[state];
  const loaded = query.data?.pages.flatMap((page) => page.changes) ?? [];
  const search = filter.trim().toLowerCase();
  const shown = loaded.filter((change) =>
    [
      change.title,
      String(change.number),
      change.openedBy,
      change.sourceRepo,
      change.sourceRef,
      change.targetRef,
    ].some((value) => value.toLowerCase().includes(search)),
  );
  return (
    <section className="bonsai-changes-tab" aria-label="Repository Changes">
      <h1 className="sr-only">Changes</h1>
      <Tabs
        value={state}
        onValueChange={(value) => {
          const next = states.find((item) => item === value);
          if (next) setState(next);
        }}
      >
        <div className="bonsai-changes-controls">
          <TabsList aria-label="Change state">
            {states.map((value) => (
              <TabsTrigger key={value} value={value}>
                {value.charAt(0).toUpperCase() + value.slice(1)}{" "}
                {queries[value].data ? (
                  <span
                    className="bonsai-changes-count"
                    title={
                      queries[value].hasNextPage
                        ? "Loaded Changes; more available"
                        : "Changes in this state"
                    }
                  >
                    {queries[value].data.pages.reduce(
                      (count, page) => count + page.changes.length,
                      0,
                    )}
                    {queries[value].hasNextPage ? "+" : ""}
                  </span>
                ) : null}
              </TabsTrigger>
            ))}
          </TabsList>
          <Input
            type="search"
            aria-label="Filter changes"
            placeholder="Filter changes"
            value={filter}
            onChange={(event) => {
              setFilter(event.target.value);
            }}
          />
        </div>
        <TabsContent value={state}>
          {query.isPending ? (
            <Loading label={`Loading ${state} Changes`} />
          ) : query.isError && !query.data ? (
            <Failure
              error={query.error}
              retry={() => {
                void query.refetch();
              }}
            />
          ) : (
            <>
              <ChangeRows changes={shown} colors={colors} />
              {shown.length === 0 ? (
                <EmptyState
                  title={search ? "No matching Changes" : `No ${state} Changes`}
                  description={
                    search
                      ? "Try a different title, number, author or branch. The filter searches loaded Changes."
                      : "Changes in this state appear here."
                  }
                />
              ) : null}
              {query.error ? (
                <div className="bonsai-changes-recovery">
                  <Failure
                    error={query.error}
                    retry={() => {
                      void (query.isFetchNextPageError
                        ? query.fetchNextPage()
                        : query.refetch());
                    }}
                  />
                  {query.isFetchNextPageError ? (
                    <Button
                      size="sm"
                      variant="outline"
                      disabled={query.isFetching}
                      onClick={() => {
                        void query.refetch();
                      }}
                    >
                      Refresh list
                    </Button>
                  ) : null}
                </div>
              ) : null}
              <div className="bonsai-changes-paging">
                <span>
                  {shown.length} shown · {loaded.length} loaded
                </span>
                {query.hasNextPage ? (
                  <Button
                    size="sm"
                    variant="outline"
                    disabled={query.isFetchingNextPage}
                    onClick={() => {
                      void query.fetchNextPage();
                    }}
                  >
                    {query.isFetchingNextPage ? "Loading…" : "Load more"}
                  </Button>
                ) : null}
              </div>
            </>
          )}
        </TabsContent>
      </Tabs>
    </section>
  );
}
