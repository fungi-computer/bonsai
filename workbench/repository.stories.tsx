import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import * as fixture from "../test/browser/redesign-fixture.js";
import { createProofHost } from "../test/browser/redesign-host.js";
import { RepoPage } from "../web/pages.js";
import { RouterProvider } from "../web/router.js";

export default { title: "Bonsai" };

const repo = "koi-pond";
const olderHash = "0123456789abcdef0123456789abcdef01234567";

function historyClient() {
  const client = new QueryClient({
    defaultOptions: { queries: { staleTime: Infinity, retry: false } },
  });
  client.setQueryData(["repos"], fixture.repos);
  client.setQueryData(["repo", repo], fixture.repositories[0]);
  client.setQueryData(["agents"], fixture.agents);
  client.setQueryData(["graph", repo], fixture.graph);
  client.setQueryData(["issues", repo, "main"], fixture.issues);
  client.setQueryData(["changes", repo, "counts"], fixture.countsFor(repo));
  client.setQueryData(["commits", repo, "main"], {
    pages: [{ commits: fixture.commitDetails }],
    pageParams: [undefined],
  });
  for (const row of fixture.commitDetails) {
    const node = fixture.graph.nodes.find(
      ({ hash }) => hash === row.commit.hash,
    );
    client.setQueryData(["commit", node?.origin ?? repo, row.commit.hash], row);
  }
  const [first] = fixture.commitDetails;
  if (!first) throw new Error("Missing Koi Pond commits");
  client.setQueryData(["commit", repo, olderHash], {
    ...first,
    commit: { ...first.commit, hash: olderHash, message: "Dig the first pond" },
  });
  client.setQueryData(["events", repo], fixture.activity);
  client.setQueryData(["changes", repo], fixture.changes);
  return client;
}

export const History = () => <Repository />;

/** A link names a commit older than the pages read so far. */
export const HistoryOlderCommit = () => <Repository commit={olderHash} />;

/** Nobody pushed in the last 15 minutes: no empty Working now heading. */
export const ActivityQuiet = () => <Repository tab="activity" />;

function Repository({
  commit,
  tab = "commits",
}: {
  commit?: string;
  tab?: "commits" | "activity";
}) {
  const [client] = useState(historyClient);
  const [host] = useState(createProofHost);
  const main = fixture.graph.lanes.find((lane) => lane.canonical);
  if (!main) throw new Error("Missing main lane in Koi Pond history");
  return (
    <QueryClientProvider client={client}>
      <RouterProvider navigation={host.navigation}>
        <div className="caps-app-canvas">
          <host.ProofHeader />
          <main className="bonsai-page">
            <RepoPage
              route={{
                page: "repo",
                repo,
                tab,
                commit: commit ?? main.head,
                ref: null,
                path: "",
                file: null,
              }}
              live={{ connected: true, error: null, fresh: new Set() }}
            />
          </main>
        </div>
      </RouterProvider>
    </QueryClientProvider>
  );
}

/** On the Hub an empty repository offers no command that cannot work there. */
export function EmptyOnTheHub() {
  return <Empty cloneUrl="https://fungi.example/teams/t/apps/b/git/pond.git" />;
}

/** On an Oyster the commands work as pasted. */
export function EmptyOnOyster() {
  return <Empty cloneUrl="http://127.0.0.1:29800/git/bonsai/pond.git" />;
}

function Empty({ cloneUrl }: { cloneUrl: string }) {
  const [client] = useState(() => {
    const filled = historyClient();
    const detail = fixture.repositories[0];
    filled.setQueryData(["repo", repo], { ...detail, cloneUrl, empty: true });
    return filled;
  });
  const [host] = useState(createProofHost);
  return (
    <QueryClientProvider client={client}>
      <RouterProvider navigation={host.navigation}>
        <div className="caps-app-canvas">
          <host.ProofHeader />
          <main className="bonsai-page">
            <RepoPage
              route={{
                page: "repo",
                repo,
                tab: "code",
                ref: null,
                path: "",
                file: null,
              }}
              live={{ connected: true, error: null, fresh: new Set() }}
            />
          </main>
        </div>
      </RouterProvider>
    </QueryClientProvider>
  );
}
