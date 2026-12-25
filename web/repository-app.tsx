import {
  buildOnMergeLooks,
  buildOnMergeViewSchema,
  type BuildOnMergeView,
} from "@fungi.computer/agar/build-on-merge";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Button } from "@fungi.computer/caps/components/button";
import { Status } from "@fungi.computer/caps/components/status";
import { appRegistration, repositoryApp } from "../shared/contract.js";
import { AppBuildPanel } from "./app-build-panel.js";
import { Failure, Loading, reportCaughtError } from "./parts.js";
import { callMethod } from "./transport.js";

const appKey = (repo: string) => ["apps.registration", repo];

/** Which App this repository is, and which host builds it. */
export function useRepositoryApp(repo: string) {
  return useQuery({
    queryKey: appKey(repo),
    queryFn: () => callMethod("apps.registration", { repo }, repositoryApp),
  });
}

type MergeRun = NonNullable<NonNullable<BuildOnMergeView["link"]>["run"]>;

function MergeStep({ run }: { run: MergeRun }) {
  const look = buildOnMergeLooks[run.step];
  return (
    <>
      <Status
        glyph={look.glyph}
        tone={look.tone}
        label={
          <>
            {look.label} <code>{run.sourceRevision.slice(4, 12)}</code>
          </>
        }
      />
      <p>
        Merged by {run.cause}, {new Date(run.updatedAt).toLocaleString()}
      </p>
      {run.reason !== null && run.step !== "replaced" ? (
        <p className="whitespace-pre-wrap break-words">{run.reason}</p>
      ) : null}
    </>
  );
}

/** What the Hub does with a push to main. It is turned on and run there. */
function BuildOnMerge({ repo }: { repo: string }) {
  const merge = useQuery({
    queryKey: ["apps.buildOnMerge", repo],
    queryFn: () =>
      callMethod("apps.buildOnMerge", { repo }, buildOnMergeViewSchema),
    // A push arrives without a click here, so the page keeps looking.
    refetchInterval: (query) => (query.state.status === "error" ? false : 5000),
  });
  if (merge.isPending) return <Loading label="Loading build on merge" />;
  if (merge.isError)
    return (
      <Failure
        what="Build on merge"
        error={merge.error}
        retry={() => {
          void merge.refetch();
        }}
      />
    );
  const { link, manageUrl } = merge.data;
  return (
    <section aria-labelledby="repository-merge-title" aria-live="polite">
      <h2 id="repository-merge-title">Build on merge</h2>
      {link === null ? (
        <p>
          A push to main can build this repository's App, check it and install
          it by itself. It is off.
        </p>
      ) : (
        <>
          <p>
            A push to main builds {link.appName} on {link.computerName} and
            installs it.
          </p>
          {link.run === null ? (
            <p>No version yet. The next push to main starts one.</p>
          ) : (
            <MergeStep run={link.run} />
          )}
          {link.next === null ? null : (
            <>
              <h3>Next</h3>
              <MergeStep run={link.next} />
            </>
          )}
          {link.publicAddressBehind ? (
            <p>The App's public address still shows another version.</p>
          ) : null}
        </>
      )}
      <a href={manageUrl} target="_blank" rel="noreferrer">
        {link === null ? "Set up build on merge" : "Manage build on merge"}
      </a>
    </section>
  );
}

/** Fungi Hub builds and installs on its own page, so Bonsai only registers. */
function HostedApp({
  repo,
  installUrl,
}: {
  repo: string;
  installUrl: string | null;
}) {
  const client = useQueryClient();
  const register = useMutation({
    mutationFn: () => callMethod("apps.register", { repo }, appRegistration),
    onSuccess: () => client.invalidateQueries({ queryKey: appKey(repo) }),
    onError: (cause) => {
      reportCaughtError(
        cause,
        "The server did not confirm that this repository is an App.",
      );
    },
  });
  return (
    <section aria-labelledby="repository-app-title">
      <h2 id="repository-app-title">App</h2>
      {installUrl === null ? (
        <>
          <p>
            Turn this repository into an App that only your Team can use. Its
            package.json on main says how to build it.
          </p>
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={register.isPending}
            onClick={() => {
              register.mutate();
            }}
          >
            {register.isPending ? "Making it an App…" : "Make this an App"}
          </Button>
        </>
      ) : (
        <>
          <Status
            glyph="dot"
            tone="success"
            label="This repository is an App of your Team."
          />
          <p>
            Build the newest commit on main, look at what the App may do, then
            install it.
          </p>
          <a href={installUrl} target="_blank" rel="noreferrer">
            Build and install
          </a>
        </>
      )}
    </section>
  );
}

export function RepositoryApp({ repo }: { repo: string }) {
  const app = useRepositoryApp(repo);
  if (app.isPending) return <Loading label="Loading App" />;
  if (app.isError)
    return (
      <Failure
        what="App"
        error={app.error}
        retry={() => {
          void app.refetch();
        }}
      />
    );
  return app.data.host === "hub" ? (
    <>
      <HostedApp repo={repo} installUrl={app.data.app?.installUrl ?? null} />
      <BuildOnMerge repo={repo} />
    </>
  ) : (
    <AppBuildPanel repo={repo} />
  );
}
