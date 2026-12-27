import { replayKey } from "@fungi.computer/cairn";
import { useEffect, useState } from "react";
import {
  useMutation,
  useQuery,
  useQueryClient,
  type QueryClient,
} from "@tanstack/react-query";
import * as S from "effect/Schema";
import { z } from "zod";
import { workflowDefinitionSchema } from "@fungi.computer/braid";
import {
  hostStatusReply,
  runReply,
  runsReplySchema,
} from "@fungi.computer/workflows-wire";
import {
  RunTimeline,
  runStatusSchema,
  runSteps,
  terminal,
  timelineItems,
} from "@fungi.computer/trellis/run-timeline";
import template from "@fungi.computer/trellis/templates/bonsai-build-on-merge" with { type: "json" };
import { Button } from "@fungi.computer/caps/components/button";
import { Input } from "@fungi.computer/caps/components/input";
import { Select } from "@fungi.computer/caps/components/select";
import { Status } from "@fungi.computer/caps/components/status";
import { useRepo } from "./api.js";
import { pendingSchema } from "@fungi.computer/agar";
import { appBuildView, appRegistration } from "../shared/contract.js";
import { callMethod } from "./transport.js";
import { Failure, requestFailureText, reportCaughtError } from "./parts.js";

const buildStatus = z.union([pendingSchema, appBuildView]).nullable();
const definition = S.decodeUnknownSync(workflowDefinitionSchema)(
  template.definition,
);
// The build template binds its steps to this App itself.
const appDisplay = Object.fromEntries(
  Object.values(definition.apps).map(({ appId }) => [
    appId,
    { displayName: "Bonsai", icon: "bonsai" },
  ]),
);

// One notice per current failure, retained for this App's query-client lifetime.
// Navigating away from Settings does not make an old failure a new event.
const failureNotices = new WeakMap<QueryClient, Map<string, string>>();
function reportBuildFailure(
  client: QueryClient,
  key: string,
  source: string,
  message: string,
) {
  let notices = failureNotices.get(client);
  if (notices === undefined) {
    notices = new Map();
    failureNotices.set(client, notices);
  }
  const identity = JSON.stringify([source, message]);
  if (notices.get(key) === identity) return;
  notices.set(key, identity);
  reportCaughtError(new Error(message));
}

async function readBuildRun(runId: string) {
  const reply = await callMethod(
    "apps.buildWorkflowRun",
    { runId },
    hostStatusReply,
  );
  if (!("runId" in reply)) throw new Error(reply.error);
  const parsed = runStatusSchema.safeParse(reply);
  if (!parsed.success)
    throw new Error(
      "Invalid build Workflow reply: " +
        parsed.error.issues.map((issue) => issue.message).join("; "),
    );
  return parsed.data;
}

/** Both this owner action and accepted main pushes start the same Workflow.
 * Only its host-attested install step selects a Release; the panel never does. */
export function AppBuildPanel({ repo }: { repo: string }) {
  const queryClient = useQueryClient();
  const repository = useRepo(repo);
  const [appId, setAppId] = useState<string | null>(null);
  const [sourceRevision, setSourceRevision] = useState<string | null>(null);
  const [installationId, setInstallationId] = useState<string | null>(null);
  const [runId, setRunId] = useState<string | null>(null);
  const statusKey = ["apps.buildStatus", repo];
  const status = useQuery({
    queryKey: statusKey,
    queryFn: () => callMethod("apps.buildStatus", { repo }, buildStatus),
    refetchInterval: (query) => (query.state.status === "error" ? false : 5000),
  });
  const settled =
    status.data == null || "kind" in status.data ? null : status.data;
  const selectedAppId = appId ?? settled?.appId ?? "";
  const branches = (repository.data?.refs ?? []).filter((ref) =>
    ref.name.startsWith("refs/heads/"),
  );
  const defaultHead = branches.find(
    (ref) =>
      ref.name === `refs/heads/${repository.data?.defaultBranch ?? "main"}`,
  )?.hash;
  const selectedRevision =
    sourceRevision ??
    (defaultHead ? `git:${defaultHead}` : (settled?.sourceRevision ?? ""));
  const selectedInstallationId = installationId ?? repo;
  const runs = useQuery({
    queryKey: ["apps.buildWorkflowRuns"],
    queryFn: async () => {
      const reply = await callMethod(
        "apps.buildWorkflowRuns",
        {},
        runsReplySchema,
      );
      if ("error" in reply) throw new Error(reply.error);
      return reply;
    },
    enabled: selectedAppId !== "",
    refetchInterval: (query) => (query.state.status === "error" ? false : 5000),
  });
  const recent = runs.data?.runs;
  const latest = useQuery({
    queryKey: ["apps.latestBuildWorkflowRun", selectedAppId, recent],
    enabled: selectedAppId !== "" && recent !== undefined,
    queryFn: async ({ signal }) => {
      for (const row of [...(recent ?? [])].sort(
        (a, b) => b.startedAt - a.startedAt,
      )) {
        signal.throwIfAborted();
        const candidate = await queryClient.query({
          queryKey: ["apps.buildWorkflowRun", row.runId],
          queryFn: () => readBuildRun(row.runId),
          staleTime: 5000,
        });
        if (candidate.input?.appId === selectedAppId) return candidate.runId;
      }
      return null;
    },
  });
  const selectedRunId = runId ?? latest.data ?? null;
  const run = useQuery({
    queryKey: ["apps.buildWorkflowRun", selectedRunId],
    enabled: selectedRunId !== null,
    queryFn: () => {
      if (selectedRunId === null) throw new Error("No Workflow run selected");
      return readBuildRun(selectedRunId);
    },
    staleTime: 5000,
    refetchInterval: (query) =>
      query.state.status === "error" ||
      (query.state.data !== undefined &&
        (query.state.data.outcome !== "active" ||
          terminal(query.state.data.status)))
        ? false
        : 2000,
  });
  const workflow = run.data;
  const manualObserved =
    latest.isSuccess &&
    runId !== null &&
    recent?.some((row) => row.runId === runId) === true &&
    workflow?.input?.appId === selectedAppId;
  useEffect(() => {
    if (manualObserved) setRunId(null);
  }, [manualObserved]);
  const showStored = workflow
    ? workflow.input?.appId === settled?.appId &&
      workflow.input?.sourceRevision === settled?.sourceRevision
    : selectedRunId === null && runs.isSuccess && latest.isSuccess;
  const failure = z
    .union([
      z.string(),
      z.object({ message: z.string() }).transform((error) => error.message),
    ])
    .safeParse(workflow?.error);
  const workflowError =
    workflow?.error == null
      ? null
      : (requestFailureText(workflow.error) ??
        (failure.success && failure.data.trim()
          ? failure.data
          : "The build failed without recording a reason."));
  const storedError =
    settled?.installation?.kind === "failed"
      ? settled.installation.detail
      : settled?.status === "failed" || settled?.status === "revoked"
        ? settled.detail
        : null;
  useEffect(() => {
    if (storedError && settled && showStored && !workflow)
      reportBuildFailure(
        queryClient,
        repo + ":stored",
        settled.jobId,
        storedError,
      );
  }, [queryClient, repo, settled, showStored, storedError, workflow]);
  useEffect(() => {
    if (workflowError && workflow)
      reportBuildFailure(
        queryClient,
        repo + ":workflow",
        workflow.runId,
        workflowError,
      );
  }, [queryClient, repo, workflow, workflowError]);
  const build = useMutation({
    mutationFn: async () => {
      const started = await callMethod(
        "apps.startBuildWorkflow",
        {
          repo,
          sourceRevision: selectedRevision,
          installationId: selectedInstallationId,
          requestId: replayKey(),
        },
        runReply,
      );
      if ("error" in started) throw new Error(started.error);
      if (started.kind === "invalid")
        throw new Error(
          "Cannot start the build Workflow: " +
            started.issues.map((issue) => issue.message).join("; "),
        );
      if (started.kind === "conflict")
        throw new Error(
          "This build request was already used for a different build. Start a new build.",
        );
      return started;
    },
    onError: (cause) => {
      reportCaughtError(
        cause,
        "The server did not confirm that the build started.",
      );
    },
    onSuccess: (started) => {
      setRunId(started.runId);
      void queryClient.invalidateQueries({
        queryKey: ["apps.buildWorkflowRuns"],
      });
    },
  });
  const registration = useMutation({
    mutationFn: () => callMethod("apps.register", { repo }, appRegistration),
    onError: (cause) => {
      reportCaughtError(cause, "The server did not confirm App registration.");
    },
    onSuccess: (registered) => {
      setAppId(registered.appId);
      setSourceRevision(registered.sourceRevision);
      setInstallationId(repo);
      setRunId(null);
      queryClient.setQueryData(statusKey, null);
      build.reset();
    },
  });
  const busy = build.isPending || registration.isPending;
  return (
    <>
      <section aria-labelledby="repository-app-title">
        <h2 id="repository-app-title">App</h2>
        {selectedAppId ? (
          <Status
            glyph="dot"
            tone="success"
            label={
              <>
                Registered as <code>{selectedAppId}</code> from package.json on
                main
              </>
            }
          />
        ) : (
          <p>
            Register the App recipe in package.json on main before building.
          </p>
        )}
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => {
            registration.mutate();
          }}
          loading={registration.isPending}
          loadingLabel="Registering…"
        >
          {selectedAppId ? "Refresh App recipe" : "Make this an App"}
        </Button>
      </section>
      <section aria-labelledby="repository-build-title">
        <h2 id="repository-build-title">Build &amp; install</h2>
        <p className="bonsai-settings-note">
          Builds in a hosted Computer, verifies the Release, then installs it.
          Only the owner may do this.
        </p>
        <form
          className="bonsai-build-form"
          onSubmit={(event) => {
            event.preventDefault();
            if (
              selectedAppId &&
              selectedRevision &&
              selectedInstallationId &&
              !busy
            )
              build.mutate();
          }}
        >
          <label htmlFor="app-build-source-revision">
            <span>Revision</span>
            <Select
              id="app-build-source-revision"
              value={selectedRevision}
              disabled={busy}
              onChange={(event) => {
                setSourceRevision(event.target.value);
              }}
            >
              {selectedRevision === "" ? (
                <option value="">Choose a branch</option>
              ) : null}
              {branches.map((branch) => (
                <option key={branch.name} value={`git:${branch.hash}`}>
                  {branch.name.slice("refs/heads/".length)} ·{" "}
                  {branch.hash.slice(0, 7)}
                </option>
              ))}
              {selectedRevision &&
              !branches.some(
                (branch) => selectedRevision === `git:${branch.hash}`,
              ) ? (
                <option value={selectedRevision}>
                  Commit · {selectedRevision.slice(4, 11)}
                </option>
              ) : null}
            </Select>
          </label>
          <label htmlFor="app-install-id">
            <span>Install as</span>
            <Input
              id="app-install-id"
              value={selectedInstallationId}
              onChange={(event) => {
                setInstallationId(event.target.value);
              }}
              disabled={busy}
            />
          </label>
          <Button
            size="sm"
            type="submit"
            disabled={
              !selectedAppId ||
              !selectedRevision ||
              !selectedInstallationId ||
              busy
            }
            loading={build.isPending}
            loadingLabel="Starting Workflow…"
          >
            Build & install
          </Button>
        </form>
      </section>
      <section aria-label="Latest repository build">
        <h2>Latest build</h2>
        {status.isPending ? <p role="status">Loading latest build…</p> : null}
        {status.isError ? (
          <Failure
            what="Latest build status"
            error={status.error}
            retry={() => {
              void status.refetch();
            }}
          />
        ) : null}
        {latest.isError ? (
          <Failure
            what="Latest build"
            error={latest.error}
            retry={() => {
              void latest.refetch();
            }}
          />
        ) : null}
        {runs.isError ? (
          <Failure
            what="Build runs"
            error={runs.error}
            retry={() => {
              void runs.refetch();
            }}
          />
        ) : null}
        {run.isError ? (
          <Failure
            what="Build steps"
            error={run.error}
            retry={() => {
              void run.refetch();
            }}
          />
        ) : null}
        {selectedRunId !== null && run.isPending ? (
          <p role="status">Loading Workflow steps…</p>
        ) : null}
        {workflow ? (
          <div className="bonsai-build-timeline">
            <p role="status">
              {workflow.title} · {workflow.status}
            </p>
            <RunTimeline
              items={timelineItems(
                runSteps(workflow.events, workflow.outcome, workflow.reviews),
                definition,
                appDisplay,
              ).map((item) => {
                if (item.state !== "failed") return item;
                const cause =
                  item.step.errorMessage?.trim() ??
                  workflowError ??
                  (item.step.refusal === "dispatch_failed"
                    ? "The workflow could not send this step to the App."
                    : "This build step failed without recording a reason.");
                return {
                  ...item,
                  detail: undefined,
                  step: { ...item.step, errorMessage: cause },
                };
              })}
            />
          </div>
        ) : null}
        {selectedRunId === null && status.isSuccess && status.data === null ? (
          <p role="status">No build recorded yet.</p>
        ) : null}
        {status.data != null && "kind" in status.data && !workflow ? (
          <p role="status">Build or automatic installation is still running.</p>
        ) : null}
        {settled && !workflow && showStored ? (
          <Status
            glyph="dot"
            tone={
              settled.status === "succeeded"
                ? "success"
                : settled.status === "running"
                  ? "info"
                  : "error"
            }
            label={
              settled.status === "succeeded"
                ? "Build succeeded"
                : settled.status === "running"
                  ? "Build running"
                  : `Build ${settled.status}`
            }
          />
        ) : null}
        {settled?.status === "interrupted" && showStored ? (
          <p role="status">Start a new build to retry.</p>
        ) : null}
        {settled?.installation?.kind === "needs_consent" &&
        !workflowError &&
        showStored ? (
          <p role="status">
            Needs owner consent. Automatic installation left any previous
            Release unchanged.
          </p>
        ) : null}
        {settled?.installation?.kind === "installed" &&
        !workflow &&
        showStored ? (
          <p role="status">
            Installed as {settled.installation.installationId}.
          </p>
        ) : null}
      </section>
    </>
  );
}
