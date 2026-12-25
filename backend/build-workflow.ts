import * as S from "effect/Schema";
import * as z from "zod";
import { parseSha256Digest } from "@fungi.computer/puffball";
import {
  appGitPushFactSchema,
  type AppGitPushFact,
} from "@fungi.computer/agar/git";
import { pushedMainRevision } from "@fungi.computer/agar/build-on-merge";
import { contentDigest, workflowDefinitionSchema } from "@fungi.computer/braid";
import type { GraphStartRequest } from "@fungi.computer/braid/runtime";
import {
  repositoryAppRefusalSchema,
  repositoryWorkflowSourceSchema,
  runReply,
  runsReplySchema,
} from "@fungi.computer/workflows-wire";
import { AppMethodRefusal } from "@fungi.computer/agar/backend-definition";
import type { AppBuildWorkflowInput } from "../shared/contract.js";
import template from "@fungi.computer/trellis/templates/bonsai-build-on-merge" with { type: "json" };

export type RepositoryWorkflowSource =
  typeof repositoryWorkflowSourceSchema.Type;
export type BuildWorkflowRunReply = ReturnType<typeof runReply.parse>;

/** The Workflow host's own reason, without its closing period. */
function whyNotStarted(reply: BuildWorkflowRunReply): string {
  const reason =
    "error" in reply
      ? reply.error
      : reply.kind === "invalid"
        ? reply.issues.map(({ message }) => message).join("; ")
        : "this request was already used for another build";
  return reason.replace(/\.+$/u, "") || "the Workflow host gave no reason";
}

export type BuildWorkflowBindings = Readonly<{
  APPS?: Readonly<{
    repository(input: {
      repo: string;
    }): Promise<
      RepositoryWorkflowSource | typeof repositoryAppRefusalSchema.Type | null
    >;
  }>;
  WORKFLOWS?: Readonly<{
    runs(input: {
      workflowId?: string;
    }): Promise<ReturnType<typeof runsReplySchema.parse>>;
    runGraph(input: GraphStartRequest): Promise<BuildWorkflowRunReply>;
    graphStatus(input: { runId: string }): Promise<typeof S.Json.Type>;
  }>;
}>;

/** The App registered from this repository, or null when there is none. */
async function buildSource(env: BuildWorkflowBindings, repo: string) {
  if (env.APPS === undefined)
    throw new AppMethodRefusal(
      "unavailable",
      "This server can't look up App source.",
    );
  const source = S.decodeUnknownSync(
    S.NullOr(
      S.Union([repositoryWorkflowSourceSchema, repositoryAppRefusalSchema]),
    ),
  )(await env.APPS.repository({ repo }));
  if (source !== null && "error" in source)
    throw new AppMethodRefusal("unavailable", source.error);
  return source;
}

// A host puts every binding in `env` and refuses an ungranted one when called.
const notGranted = z.object({ code: z.literal("binding_not_granted") });

/** As {@link buildSource}; null also where a push may not build Apps, as on the Hub. */
async function pushedBuildSource(env: BuildWorkflowBindings, repo: string) {
  try {
    return await buildSource(env, repo);
  } catch (cause) {
    if (notGranted.safeParse(cause).success) return null;
    throw cause;
  }
}

/** One request path for accepted main pushes and an explicit owner action.
 * The host owns lifecycle identity; manual request IDs are ordinary call replay
 * keys. Neither entrypoint constructs a call frame or installs as this App. */
async function requestBuildWorkflow(
  env: BuildWorkflowBindings,
  source: RepositoryWorkflowSource,
  input: AppBuildWorkflowInput,
) {
  if (env.WORKFLOWS === undefined)
    throw new AppMethodRefusal(
      "unavailable",
      "Bonsai isn't allowed to run Workflows. A Team owner or admin can allow it in the App's permissions.",
    );
  const stock = S.decodeUnknownSync(workflowDefinitionSchema)(
    template.definition,
  );
  const definition = {
    ...stock,
    apps: { bonsai: { appId: source.callerAppId } },
  };
  const response = runReply.parse(
    await env.WORKFLOWS.runGraph({
      requestId: input.requestId,
      definition,
      bindings: { bonsai: source.installationId },
      input: {
        appId: source.appId,
        sourceRevision: input.sourceRevision,
        installationId: input.installationId,
      },
      published: {
        workflowId: template.id,
        commit: source.callerSourceRevision.slice(4),
        digest: parseSha256Digest(await contentDigest(definition)),
      },
    }),
  );
  if (
    !("kind" in response) ||
    (response.kind !== "started" && response.kind !== "replay")
  ) {
    console.warn(
      JSON.stringify({ event: "bonsai_build_not_started", response }),
    );
    // Trying again cannot help a definition the host found invalid.
    const invalid = "kind" in response && response.kind === "invalid";
    const why = `The build didn't start: ${whyNotStarted(response)}.`;
    throw new AppMethodRefusal(
      invalid ? "invalid" : "unavailable",
      invalid ? why : `${why} Try again.`,
    );
  }
  return response;
}

/** The host journal supplies the accepted main head, never an App merge event. */
export async function startBuildWorkflow(
  env: BuildWorkflowBindings,
  raw: AppGitPushFact,
): Promise<void> {
  const fact = appGitPushFactSchema.parse(raw);
  const sourceRevision = pushedMainRevision(fact);
  if (sourceRevision === null) return;
  const source = await pushedBuildSource(env, fact.repository);
  if (source === null) return;
  await requestBuildWorkflow(env, source, {
    repo: fact.repository,
    sourceRevision,
    installationId: fact.repository,
    requestId: fact.eventId,
  });
}

/** Owner calls use the same retained definition, verification and node authority. */
export async function startManualBuildWorkflow(
  env: BuildWorkflowBindings,
  input: AppBuildWorkflowInput,
) {
  const source = await buildSource(env, input.repo);
  if (source === null)
    throw new AppMethodRefusal(
      "not_found",
      "This repository is not registered as an App",
    );
  return requestBuildWorkflow(env, source, input);
}

/** Discover host-owned runs after a push, without materializing a trigger ledger. */
export async function readBuildWorkflowRuns(env: BuildWorkflowBindings) {
  if (env.WORKFLOWS === undefined)
    throw new AppMethodRefusal(
      "unavailable",
      "Bonsai isn't allowed to run Workflows. A Team owner or admin can allow it in the App's permissions.",
    );
  return runsReplySchema.parse(
    await env.WORKFLOWS.runs({ workflowId: template.id }),
  );
}
