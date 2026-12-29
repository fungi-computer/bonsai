import { useMemo, useState } from "react";
import { KeyRound, Plus } from "lucide-react";
import { useChrome, type ChromeCommand } from "@fungi.computer/agar/react";
import { EmptyState } from "@fungi.computer/caps/blocks/empty-state";
import { useAgents, useRepos } from "../api.js";
import { useHostGitAccess } from "../host-access.js";
import { requestGitAccess } from "../transport.js";
import {
  agentColors,
  Failure,
  useReadFailure,
  reportCaughtError,
  unansweredGitAccess,
} from "../parts.js";
import { NewRepositoryDialog } from "../new-repository.js";
import { HomeLoading } from "./home-loading.js";
import { Queue } from "./queue.js";
import { Repositories } from "./repositories.js";
import "./home.css";

function repositoryCreation(
  create: () => void,
  disabled: boolean,
): ChromeCommand {
  return {
    id: "new-repository",
    label: "New repository",
    variant: "primary",
    disabled,
    run: () => {
      if (!disabled) create();
    },
  };
}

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
              : "Open Settings, then Apps, and allow Git for Bonsai.",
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
        actionList={[
          needsAccess
            ? {
                label: asking
                  ? "Waiting for Git access…"
                  : "Approve Git access",
                icon: <KeyRound />,
                pending: asking,
                onSelect: () => {
                  if (!asking) void approve();
                },
              }
            : {
                label: "New repository",
                icon: <Plus />,
                disabled: creating,
                onSelect: create,
              },
        ]}
        description={
          needsAccess
            ? "Approve Git access first, then create a repository for your agents."
            : "Keep files and their history, with a separate working copy for each agent."
        }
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
    views: {
      items: [
        { id: "changes", label: "Changes" },
        { id: "repositories", label: "Repositories" },
      ],
      value: tab,
      select: (id) => {
        if (id === "changes" || id === "repositories") setTab(id);
      },
    },
    primary:
      hasRepos && access !== "missing"
        ? [
            repositoryCreation(() => {
              setCreating(true);
            }, creating),
          ]
        : [],
  });
  return (
    <div className="bonsai-home">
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
          <HomeLoading label="Loading repositories" />
        </section>
      ) : repos.isError && repos.data === undefined ? (
        <section className="bonsai-home-frame" aria-label="Repositories">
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
      <NewRepositoryDialog open={creating} onOpenChange={setCreating} />
    </div>
  );
}
