import { useRepo } from "./api.js";
import { useRepositoryChrome } from "./repo-navigation.js";
import { useQueryClient } from "@tanstack/react-query";
import { ConfirmAction } from "@fungi.computer/caps/components/confirm-action";
import { repositoryDeletion } from "../shared/repository-deletion.js";
import { callMethod } from "./transport.js";
import { useRouter } from "./router.js";
import { RepositoryApp, useRepositoryApp } from "./repository-app.js";
import {
  Failure,
  Loading,
  reportCaughtError,
  useReadFailure,
} from "./parts.js";
import "./repo-settings.css";

/** Keep cleanup retry usable after the public repository entry is withdrawn. */
export function RepoSettings({ repo }: { repo: string }) {
  const { go } = useRouter();
  const detail = useRepo(repo);
  const app = useRepositoryApp(repo);
  const isApp = app.data?.host === "hub" && app.data.app !== null;
  useReadFailure(
    "Repository settings",
    detail.data === undefined ? null : detail.error,
    detail.refetch,
  );
  const route = {
    page: "repo",
    repo,
    tab: "settings",
    ref: null,
    path: "",
    file: null,
  } as const;
  useRepositoryChrome(route, detail.data);
  const client = useQueryClient();
  const remove = async () => {
    await callMethod("repos.delete", { repo }, repositoryDeletion);
    client.removeQueries({ queryKey: ["repo", repo] });
    await client.invalidateQueries({ queryKey: ["repos"] });
    go("/", { replace: true });
  };
  return (
    <div className="bonsai-settings-page">
      <div className="bonsai-settings">
        {detail.isPending ? (
          <Loading label="Loading repository settings" />
        ) : null}
        {detail.isError && detail.data === undefined ? (
          <Failure
            what="Repository settings"
            error={detail.error}
            retry={() => {
              void detail.refetch();
            }}
          />
        ) : null}
        <RepositoryApp key={repo} repo={repo} />
        <section
          aria-labelledby="repository-delete-title"
          className="bonsai-settings-delete"
        >
          <h2 id="repository-delete-title">Delete repository</h2>
          <p>
            Removes <strong className="break-all">{repo}</strong> and its Git
            history permanently. Only the owner can delete a repository. Delete
            its forks first.
          </p>
          {isApp ? (
            <p>
              This repository is also an App of your Team. If you delete it, the
              App leaves the Bazaar and its public address closes. Whoever has
              the App keeps it, but nobody can build it again.
            </p>
          ) : null}
          <ConfirmAction
            mode="type"
            phrase={repo}
            label="Delete repository…"
            confirmLabel="Confirm deletion"
            variant="outline"
            size="sm"
            onConfirm={remove}
            onError={(cause) => {
              reportCaughtError(
                cause,
                "The server did not confirm repository deletion.",
              );
            }}
          />
        </section>
      </div>
    </div>
  );
}
