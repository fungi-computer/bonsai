import { useMemo, useState } from "react";
import { useChrome } from "@fungi.computer/agar/react";
import { Button } from "@fungi.computer/caps/components/button";
import {
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
} from "@fungi.computer/caps/components/tabs";
import { Sigil } from "@fungi.computer/sigils";
import { useAgents, useRepos } from "../api.js";
import { useHostGitAccess } from "../host-access.js";
import { requestGitAccess } from "../transport.js";
import { agentColors, Failure, Loading, reportCaughtError } from "../parts.js";
import { NewRepositoryDialog } from "../new-repository.js";
import { Queue } from "./queue.js";
import { Repositories } from "./repositories.js";
import "./home.css";

function FirstRun({
  missing,
  creating,
  create,
}: {
  missing: boolean;
  creating: boolean;
  create: () => void;
}) {
  const [approved, setApproved] = useState(false);
  const [asking, setAsking] = useState(false);
  const needsAccess = missing && !approved;
  async function approve() {
    setAsking(true);
    try {
      const outcome = await requestGitAccess();
      if (outcome === "granted") setApproved(true);
      else
        reportCaughtError(
          new Error(
            outcome === "declined"
              ? "Git access was declined. Bonsai needs Git access to create a repository."
              : "Open this Oyster's App settings and allow Git for Bonsai.",
          ),
        );
    } catch (error) {
      if (error instanceof Error) reportCaughtError(error);
      else
        reportCaughtError(
          new Error("Internal error, ref bonsai-git-access", { cause: error }),
        );
    } finally {
      setAsking(false);
    }
  }
  return (
    <section className="bonsai-home-first-run" aria-label="Get started">
      <Sigil name="bonsai" size={48} />
      <h1>Keep code with your agents</h1>
      <p>
        Keep files and their history, with a separate working copy for each
        agent.
      </p>
      {needsAccess ? (
        <Button
          disabled={asking}
          onClick={() => {
            void approve();
          }}
        >
          {asking ? "Waiting for Git access…" : "Approve Git access"}
        </Button>
      ) : null}
      <Button
        variant={needsAccess || creating ? "outline" : "primary"}
        disabled={needsAccess}
        onClick={create}
      >
        New repository
      </Button>
    </section>
  );
}

export function HomePage() {
  const [tab, setTab] = useState("changes");
  const [creating, setCreating] = useState(false);
  const repos = useRepos();
  const agents = useAgents();
  const colors = useMemo(() => agentColors(agents.data?.agents), [agents.data]);
  const access = useHostGitAccess();
  const hasRepos = (repos.data?.repos.length ?? 0) > 0;
  useChrome("home", {
    primary:
      hasRepos && access !== "missing"
        ? [
            {
              id: "new-repository",
              label: "New repository",
              variant:
                tab === "repositories" && !creating ? "primary" : "outline",
              run: () => {
                setCreating(true);
              },
            },
          ]
        : [],
  });
  return (
    <div className="bonsai-home">
      <Tabs value={tab} onValueChange={setTab}>
        <TabsList aria-label="Bonsai sections" className="bonsai-home-tabs">
          <TabsTrigger value="changes">Changes</TabsTrigger>
          <TabsTrigger value="repositories">Repositories</TabsTrigger>
        </TabsList>
        <TabsContent value={tab}>
          {access === "missing" ? (
            <FirstRun
              missing
              creating={creating}
              create={() => {
                setCreating(true);
              }}
            />
          ) : repos.isPending ? (
            <section className="bonsai-home-frame" aria-label="Repositories">
              <h1>Repositories</h1>
              <Loading label="Loading repositories" />
            </section>
          ) : repos.isError ? (
            <section className="bonsai-home-frame" aria-label="Repositories">
              <h1>Repositories</h1>
              <Failure
                what="Repositories"
                error={repos.error}
                retry={() => {
                  void repos.refetch();
                }}
              />
            </section>
          ) : !hasRepos ? (
            <FirstRun
              missing={false}
              creating={creating}
              create={() => {
                setCreating(true);
              }}
            />
          ) : tab === "repositories" ? (
            <Repositories repos={repos.data.repos} />
          ) : (
            <Queue colors={colors} />
          )}
        </TabsContent>
      </Tabs>
      <NewRepositoryDialog open={creating} onOpenChange={setCreating} />
    </div>
  );
}
