import { useEffect, useState } from "react";
import {
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
} from "@fungi.computer/caps/components/tabs";
import { Input } from "@fungi.computer/caps/components/input";
import { Button } from "@fungi.computer/caps/components/button";
import { EmptyState } from "@fungi.computer/caps/blocks/empty-state";
import { useChangePages, useChangeCounts } from "./api.js";
import { ChangeRows } from "./change-rows.js";
import {
  Failure,
  Loading,
  reportCaughtError,
  type AgentColors,
} from "./parts.js";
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
  const query = useChangePages(repo, state);
  const counts = useChangeCounts(repo);
  const partialError = query.data ? query.error : null;
  useEffect(() => {
    if (partialError) reportCaughtError(partialError);
  }, [partialError]);
  useEffect(() => {
    if (counts.error) reportCaughtError(counts.error);
  }, [counts.error]);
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
                {counts.data ? (
                  <span className="bonsai-changes-count">
                    {counts.data[value] +
                      (value === "open" ? counts.data.merging : 0)}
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
              what="Changes"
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
                  variant="quiet"
                  title={search ? "No matching Changes" : `No ${state} Changes`}
                  description={
                    search
                      ? "Try a different title, number, author or branch. The filter searches loaded Changes."
                      : "Changes in this state appear here."
                  }
                />
              ) : null}
              {search || query.hasNextPage || query.error ? (
                <div className="bonsai-changes-paging">
                  {search ? (
                    <span>
                      {shown.length} shown · {loaded.length} loaded
                    </span>
                  ) : null}
                  {query.error ? (
                    <>
                      <Button
                        size="sm"
                        variant="outline"
                        disabled={query.isFetching}
                        onClick={() => {
                          void (query.isFetchNextPageError
                            ? query.fetchNextPage()
                            : query.refetch());
                        }}
                      >
                        Retry
                      </Button>
                      {query.isFetchNextPageError ? (
                        <Button
                          size="sm"
                          variant="ghost"
                          disabled={query.isFetching}
                          onClick={() => {
                            void query.refetch();
                          }}
                        >
                          Refresh list
                        </Button>
                      ) : null}
                    </>
                  ) : query.hasNextPage ? (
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
              ) : null}
            </>
          )}
        </TabsContent>
      </Tabs>
    </section>
  );
}
