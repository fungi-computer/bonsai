import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { useState } from "react";
import * as fixture from "../test/browser/redesign-fixture.js";
import { createProofHost } from "../test/browser/redesign-host.js";
import { RepoPage } from "../web/pages.js";
import { RouterProvider } from "../web/router.js";

export default { title: "Bonsai" };

const repo = "koi-pond";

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
  return client;
}

export function History() {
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
                tab: "commits",
                commit: main.head,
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
