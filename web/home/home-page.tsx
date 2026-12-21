import { useMemo, useState } from "react";
import { useChrome } from "@fungi.computer/agar/react";
import {
  Tabs,
  TabsList,
  TabsTrigger,
  TabsContent,
} from "@fungi.computer/caps/components/tabs";
import { FolderGit2, ShieldCheck } from "lucide-react";
import { EmptyState } from "@fungi.computer/caps/blocks/empty-state";
import { useAgents, useRepos } from "../api.js";
import { useHostGitAccess } from "../host-access.js";
import { requestGitAccess } from "../transport.js";
import {
  agentColors,
  Failure,
  useReadFailure,
  Loading,
  reportCaughtError,
  unansweredGitAccess,
} from "../parts.js";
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
      reportCaughtError(error, unansweredGitAccess);
    } finally {
      setAsking(false);
    }
  }
  return (
    <div className="bonsai-home-first-run">
      <EmptyState
        variant="list"
        title="No repositories yet"
        description={
          needsAccess
            ? "Approve Git access first, then create a repository for your agents."
            : "Keep files and their history, with a separate working copy for each agent."
        }
        actionList={[
          ...(needsAccess
            ? [
                {
                  label: asking
                    ? "Waiting for Git access…"
                    : "Approve Git access",
                  icon: <ShieldCheck />,
                  pending: asking,
                  onSelect: () => {
                    void approve();
                  },
                },
              ]
            : []),
          {
            label: "New repository",
            icon: <FolderGit2 />,
            disabled: needsAccess,
            pending: creating,
            onSelect: create,
          },
        ]}
      />
    </div>
  );
}

export function HomePage() {
  const [tab, setTab] = useState("changes");
  const [creating, setCreating] = useState(false);
  const repos = useRepos();
  useReadFailure(
    "Repositories",
    repos.data === undefined ? null : repos.error,
    repos.refetch,
  );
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
          ) : repos.isError && repos.data === undefined ? (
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
