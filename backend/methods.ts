import * as Schema from "effect/Schema";
import {
  appSourceForkResultSchema,
  appSourceForkRefusals,
} from "@fungi.computer/puffball/publisher";
import {
  hubRepositoryAppReplySchema,
  runReply,
  hostStatusReply,
  runsReplySchema,
} from "@fungi.computer/workflows-wire";
import {
  startManualBuildWorkflow,
  readBuildWorkflowRuns,
  type BuildWorkflowBindings,
} from "./build-workflow.js";
import {
  buildOnMergeReplySchema,
  buildOnMergeViewSchema,
} from "@fungi.computer/agar/build-on-merge";
import { resultRows } from "@fungi.computer/agar/method-presentation";
import { openChangesGill, recentCommitsGill } from "./gills.js";
import {
  pickerOptionsInput,
  pickerOptionsPage,
} from "../shared/picker-options.js";
import { getRepoDetail } from "./repository-copy.js";
import { ReadCopyBudgetExceeded } from "@fungi.computer/agar/read-copy";
import { AppMethodRefusal } from "@fungi.computer/agar/backend-definition";
import { failedBuildSentence } from "./build-log-tail.js";
import {
  backgroundRuntime,
  registerBackgroundProjector,
  syncBackground,
} from "./background.js";
import {
  assertOrdinaryFileMember,
  saveFileEdit,
  syncFileEdits,
  projectQueuedFileEdit,
  readUnsavedFiles,
  settleUnsavedFile,
} from "./file-edits.js";
import {
  actorLane,
  mayEnqueueBackground,
  type BackgroundBinding,
} from "@fungi.computer/puffball/background-replay";
/**
 * Bonsai's App methods: the one API for Agents, the host and Bonsai's own UI.
 * Runtime-neutral: no Cloudflare imports here (see agar's backend rules).
 */
import {
  defineAppBackend,
  appPrecheckResultSchema,
  defineAppMethod,
  pending,
  type AppBackendMethod,
} from "@fungi.computer/agar/backend-definition";
import type { AppMethodCallContext } from "@fungi.computer/puffball/app-method-runtime";
import * as z from "zod";
import * as S from "effect/Schema";
import { appIdSchema, releaseSchema } from "@fungi.computer/puffball/effect";
import {
  gitSha1Schema,
  gitRepositoryNameSchema,
} from "@fungi.computer/puffball/git-representation";
import {
  activityPage,
  appBuildView,
  appBuildObservation,
  appBuildObservationInput,
  appBuildWorkflowInput,
  appBuildStatusInput,
  appRegistrationInput,
  repositoryApp,
  appRegistration,
  approvalResult,
  commentInput,
  commentPage,
  commentResult,
  checkRequestResult,
  checkReportResult,
  mergeResult,
  changeRecord,
  readCopyPageInput,
  policyDecision,
  agentPage,
  changeDetail,
  changePage,
  changeCounts,
  commitDetail,
  graph,
  issueFiles,
  repoDetail,
  repoPage,
  repoSummary,
  unsavedFileInput,
  unsavedFileResult,
  unsavedFiles,
  unsavedFilesInput,
} from "../shared/contract.js";
import {
  copyRebuilding,
  readCopyRebuilding,
  copyRebuildPage,
  commitPage,
  fileContent,
  fileSaveInput,
  fileSaveResult,
  fileSyncResult,
  fileDiscardInput,
  fileDiscardResult,
  fileList,
  treeListing,
} from "@fungi.computer/agar/roles/files";
import { hookEventFor } from "../shared/hooks.js";
import { repositoryDeletion } from "../shared/repository-deletion.js";
import { repoNamePattern } from "../shared/repo-name.js";
import * as changes from "./changes.js";
import * as reviews from "./reviews.js";
import { mergeChange, queueMergeChange } from "./merge.js";
import { drainOutbox } from "./state.js";
import * as service from "./service.js";
import { callerActor } from "./policy.js";
import type { Bonsai } from "./service.js";

/** The closed result `APPS.fork` answers with. */
export type AppSourceForkBindingResult =
  import("@fungi.computer/puffball/publisher").AppSourceForkResult;

/** A host binding call's wire reply: the owner route's status and body, never a key. */
export type AppsBindingReply = Readonly<{
  status: number;
  body: z.core.util.JSONType;
}>;

/** The host `APPS` binding: fork a source, build it, and install a Release. */
export type BonsaiAppsBinding = Readonly<{
  register(
    input: z.infer<typeof appRegistrationInput>,
  ): Promise<AppsBindingReply>;
  repository(
    input: z.infer<typeof appRegistrationInput>,
  ): Promise<z.core.util.JSONType>;
  /** Only a host that builds on merge by itself serves it. */
  buildOnMerge(
    input: z.infer<typeof appRegistrationInput>,
  ): Promise<z.core.util.JSONType>;
  fork(input: {
    platformAppId: string;
    name: string;
  }): Promise<AppSourceForkBindingResult>;
  build(input: {
    appId: string;
    sourceRevision: string;
    installationId?: string;
  }): Promise<AppsBindingReply>;
  buildStatus(
    input: z.infer<typeof appBuildStatusInput>,
  ): Promise<AppsBindingReply>;
  buildObservation(
    input: z.infer<typeof appBuildObservationInput>,
  ): Promise<AppsBindingReply>;
  select(input: {
    jobId: string;
    installationId: string;
    release: unknown;
  }): Promise<AppsBindingReply>;
}>;

/** What a Bonsai method runs against: the facet supplies it. */
type BonsaiMethodContext = Readonly<{
  bonsai: Bonsai;
  env?: BuildWorkflowBindings &
    Readonly<{
      BACKGROUND?: BackgroundBinding;
      APPS?: BonsaiAppsBinding;
    }>;
}>;

/** A Team Git fork is named after the App it already is. */
const namedAsApp = Schema.is(appIdSchema);

/** The screens where a person makes a repository an App. */
function registerPath(caller: AppMethodCallContext): string {
  return caller.scope.kind === "standalone"
    ? "Bonsai: More, Repository settings, Make this an App"
    : "Bonsai: More, Repository settings, Make this an App, then Build and install";
}

/** Why no Agent can make this repository an App, and what to do instead. */
function agentRegisterRefusal(
  repo: string,
  caller: AppMethodCallContext,
): string {
  return namedAsApp(repo)
    ? `${repo} is already an App, so it is never registered. Commit and push it, gitTeam.uploadObject each output, then gitTeam.publish, gitTeam.run and gitTeam.accept.`
    : `Only a person can make a project an App, and no approval changes that. The Team owner can, in ${registerPath(caller)}. Talking with the owner? Tell them "you can do this in" those screens.`;
}

/**
 * The precheck of a write no Agent can ever complete: the Hub asks it before
 * it shows anyone a card. A person's call never asks it.
 */
function agentPrecheck<Input extends z.ZodType>(
  input: Input,
  reason: (input: z.output<Input>, caller: AppMethodCallContext) => string,
) {
  return defineAppMethod({
    description: "Say why an Agent cannot do this, before anyone is asked.",
    effect: "read",
    hidden: true,
    requires: ["git.repository"],
    input,
    output: appPrecheckResultSchema,
    handler: (value, _context: BonsaiMethodContext, caller) =>
      caller.actor.kind === "agent"
        ? { ok: false as const, reason: reason(value, caller) }
        : { ok: true as const },
  });
}

const appInstallInput = z.strictObject({
  jobId: z.string().min(1).max(256),
  installationId: z.string().min(1).max(256),
  release: z.unknown(),
});
const appForkInput = z.strictObject({
  appId: z.string().min(1).max(256),
  name: z.string().min(1).max(63),
});

const bindingErrorBody = z.object({ error: z.string() });

/** Translate a refused owner-route reply into the method's typed refusal. */
function refuseBindingReply(reply: AppsBindingReply): never {
  const parsed = bindingErrorBody.safeParse(reply.body);
  const message = parsed.success
    ? parsed.data.error
    : "The server refused this without saying why. Try again.";
  throw new AppMethodRefusal(
    reply.status >= 500
      ? "unavailable"
      : reply.status === 404
        ? "not_found"
        : reply.status === 409
          ? "conflict"
          : reply.status === 403
            ? "forbidden"
            : "invalid",
    message,
  );
}

/** Install the file projection for fresh replay contexts as well as enqueue frames. */
function fileBackgroundRuntime(bonsai: Bonsai, caller: AppMethodCallContext) {
  assertOrdinaryFileMember(caller);
  registerBackgroundProjector(bonsai, "file-edit", (transition) => {
    projectQueuedFileEdit(bonsai, transition);
  });
  return backgroundRuntime(bonsai, caller);
}

async function readCopyResponse<T>(
  read: () => Promise<T>,
): Promise<T | typeof copyRebuilding> {
  try {
    return await read();
  } catch (error) {
    if (
      error instanceof ReadCopyBudgetExceeded ||
      (error instanceof AppMethodRefusal && error.code === "unavailable")
    )
      return copyRebuilding;
    throw error;
  }
}
const repo = z.string().regex(/^[a-zA-Z0-9._-]{1,128}$/u);
const ref = z.string().min(1).max(256).default("main");
const path = z.string().max(4096).default("");

const definition = defineAppBackend<BonsaiMethodContext>({
  events: {
    "git.push": {
      description: "A repository accepted a push.",
      payload: hookEventFor("git.push"),
    },
    "git.fork": {
      description: "A repository was forked.",
      payload: hookEventFor("git.fork"),
    },
    "change.opened": {
      description:
        "A fork received its first push since it was created or merged.",
      payload: hookEventFor("change.opened"),
    },
    "change.updated": {
      description: "The proposed source head changed.",
      payload: hookEventFor("change.updated"),
    },
    "change.changes_requested": {
      description: "A person requested changes on the proposed head.",
      payload: hookEventFor("change.changes_requested"),
    },
    "change.commented": {
      description: "A person or agent posted a head-pinned review comment.",
      payload: hookEventFor("change.commented"),
    },
    "change.comment_resolved": {
      description:
        "A thread author or person maintainer resolved a review thread.",
      payload: hookEventFor("change.comment_resolved"),
    },
    "change.approved": {
      description: "A person approved the proposed head.",
      payload: hookEventFor("change.approved"),
    },
    "change.checks_requested": {
      description: "Checks were requested at the proposed head.",
      payload: hookEventFor("change.checks_requested"),
    },
    "change.checked": {
      description: "A check finished at the proposed head.",
      payload: hookEventFor("change.checked"),
    },
    "change.closed": {
      description: "A Change was closed.",
      payload: hookEventFor("change.closed"),
    },
    "change.merged": {
      description: "A fork was merged into its canonical repository.",
      payload: hookEventFor("change.merged"),
    },
    "change.conflicted": {
      description: "A merge found conflicting paths.",
      payload: hookEventFor("change.conflicted"),
    },
    "repo.created": {
      description: "A canonical repository was created.",
      payload: hookEventFor("repo.created"),
    },
  },
  methods: {
    "apps.checkRegister": agentPrecheck(
      appRegistrationInput,
      ({ repo }, caller) => agentRegisterRefusal(repo, caller),
    ),
    "apps.register": defineAppMethod({
      precheck: "apps.checkRegister",
      description:
        "Make this repository an App using its main commit's package.json build recipe. The owner only, never an Agent; does not build or install it. A gitTeam fork is already an App.",
      effect: "write",
      label: "Make this repository an App",
      requires: ["git.repository"],
      input: appRegistrationInput,
      output: appRegistration,
      handler: async (input, context: BonsaiMethodContext, caller) => {
        if (caller.role !== "owner")
          throw new AppMethodRefusal(
            "forbidden",
            "Only the owner can do this.",
          );
        if (!context.env?.APPS)
          throw new AppMethodRefusal(
            "unavailable",
            "This server can't register Apps.",
          );
        const reply = await context.env.APPS.register(input);
        if (reply.status >= 400) refuseBindingReply(reply);
        return appRegistration.parse(reply.body);
      },
    }),
    "apps.registration": defineAppMethod({
      description:
        "Read whether this repository is an App of the Team, and where the Hub builds and installs it.",
      effect: "read",
      requires: ["git.repository"],
      input: appRegistrationInput,
      output: repositoryApp,
      handler: async (input, context: BonsaiMethodContext, caller) => {
        if (caller.scope.kind === "standalone")
          return { host: "oyster" as const };
        if (caller.actor.kind === "agent")
          throw new AppMethodRefusal(
            "forbidden",
            namedAsApp(input.repo)
              ? agentRegisterRefusal(input.repo, caller)
              : "An Agent can't read which App a project belongs to. A person sees it in Bonsai: More, Repository settings.",
          );
        if (!context.env?.APPS)
          throw new AppMethodRefusal(
            "unavailable",
            "Bonsai isn't allowed to register Apps. A Team owner or admin can allow it in the App's permissions.",
          );
        const reply = S.decodeUnknownSync(hubRepositoryAppReplySchema)(
          await context.env.APPS.repository(input),
        );
        if (reply !== null && "error" in reply)
          throw new AppMethodRefusal("unavailable", reply.error);
        // The Hub also names itself as the caller; only the App is shown.
        return {
          host: "hub" as const,
          app:
            reply === null
              ? null
              : { appId: reply.appId, installUrl: reply.installUrl },
        };
      },
    }),
    "apps.buildOnMerge": defineAppMethod({
      description:
        "Read whether the Hub builds this repository's App on a push to main, and how far the newest version came.",
      effect: "read",
      requires: ["git.repository"],
      input: appRegistrationInput,
      output: buildOnMergeViewSchema,
      handler: async (input, context: BonsaiMethodContext, caller) => {
        if (caller.scope.kind === "standalone" || !context.env?.APPS)
          throw new AppMethodRefusal(
            "unavailable",
            "This host does not run build on merge by itself",
          );
        const reply = buildOnMergeReplySchema.parse(
          await context.env.APPS.buildOnMerge(input),
        );
        if ("error" in reply)
          throw new AppMethodRefusal("unavailable", reply.error);
        return reply;
      },
    }),
    "apps.checkStartBuildWorkflow": agentPrecheck(
      appBuildWorkflowInput,
      () =>
        "Only the owner can start this build, never an Agent. For a gitTeam fork, use gitTeam.publish, gitTeam.run and gitTeam.accept. For a project, the owner uses Build and install in its Repository settings.",
    ),
    "apps.startBuildWorkflow": defineAppMethod({
      precheck: "apps.checkStartBuildWorkflow",
      description:
        "Build, verify and install this repository through the published Workflow. Owner only.",
      effect: "write",
      label: "Build and install this App",
      requires: ["git.repository", "workflow.run", "workflow.publish"],
      input: appBuildWorkflowInput,
      output: runReply,
      handler: (input, context: BonsaiMethodContext, caller) => {
        if (caller.role !== "owner")
          throw new AppMethodRefusal(
            "forbidden",
            "Only the owner can do this.",
          );
        return startManualBuildWorkflow(context.env ?? {}, input);
      },
    }),
    "apps.buildWorkflowRuns": defineAppMethod({
      description:
        "Discover up to fifty runs of this installation's build Workflow, including accepted main pushes. Read-only; owner only.",
      effect: "read",
      requires: ["workflow.run"],
      input: z.strictObject({}),
      output: runsReplySchema,
      handler: (_input, context: BonsaiMethodContext, caller) => {
        if (caller.role !== "owner")
          throw new AppMethodRefusal(
            "forbidden",
            "Only the owner can do this.",
          );
        return readBuildWorkflowRuns(context.env ?? {});
      },
    }),
    "apps.buildWorkflowRun": defineAppMethod({
      description:
        "Read this installation's build Workflow and its recorded step results. Owner only.",
      effect: "read",
      requires: ["workflow.run"],
      input: z.strictObject({ runId: z.string().min(1).max(256) }),
      output: hostStatusReply,
      handler: async (input, context: BonsaiMethodContext, caller) => {
        if (caller.role !== "owner")
          throw new AppMethodRefusal(
            "forbidden",
            "Only the owner can do this.",
          );
        if (context.env?.WORKFLOWS === undefined)
          throw new AppMethodRefusal(
            "unavailable",
            "Bonsai isn't allowed to run Workflows. A Team owner or admin can allow it in the App's permissions.",
          );
        return hostStatusReply.parse(
          await context.env.WORKFLOWS.graphStatus(input),
        );
      },
    }),
    "apps.build": defineAppMethod({
      description:
        "Build an App's registered source at one exact commit on this Oyster's Computer; the job keeps running after this call returns. Owner only.",
      effect: "write",
      label: "Build this App",
      // The host scopes APPS.build to a method that declares the operation's
      // own requirements; the owner check below still gates every call.
      requires: ["git.repository", "computer.execute"],
      input: z.strictObject({
        appId: z.string().min(1).max(256),
        sourceRevision: z.string().min(1).max(256),
        installationId: z.string().min(1).max(256).optional(),
      }),
      output: appBuildView,
      present: {
        rows: resultRows,
        verb: "started",
        row: ({ output }) => ({
          id: output.jobId,
          title: "Build " + output.status,
          detail: output.sourceRevision,
        }),
      },
      handler: async (input, context: BonsaiMethodContext, caller) => {
        if (caller.role !== "owner")
          throw new AppMethodRefusal(
            "forbidden",
            "Only the owner can do this.",
          );
        if (!context.env?.APPS)
          throw new AppMethodRefusal(
            "unavailable",
            "This server can't build Apps.",
          );
        const request: Parameters<BonsaiAppsBinding["build"]>[0] = {
          appId: input.appId,
          sourceRevision: input.sourceRevision,
        };
        if (input.installationId !== undefined)
          request.installationId = input.installationId;
        const reply = await context.env.APPS.build(request);
        if (reply.status >= 400) refuseBindingReply(reply);
        return appBuildView.parse(reply.body);
      },
    }),
    "apps.buildObservation": defineAppMethod({
      description:
        "Read an App build's state, result and up to 128 KiB of its saved log. Pass the returned run.log.cursor to read on. Owner only; starts nothing.",
      effect: "read",
      requires: ["git.repository", "computer.execute"],
      input: appBuildObservationInput,
      output: appBuildObservation,
      handler: async (input, context: BonsaiMethodContext, caller) => {
        if (caller.actor.kind !== "member" || caller.role !== "owner")
          throw new AppMethodRefusal(
            "forbidden",
            "Only the owner can do this.",
          );
        if (!context.env?.APPS)
          throw new AppMethodRefusal(
            "unavailable",
            "This server can't show the build.",
          );
        const reply = await context.env.APPS.buildObservation(input);
        if (reply.status >= 400) refuseBindingReply(reply);
        return appBuildObservation.parse(reply.body);
      },
    }),
    "apps.buildStatus": defineAppMethod({
      description:
        "Read one build job or discover this repository's latest job. Pending until build and automatic installation settle. Owner only.",
      effect: "read",
      // The host grants its APPS operation only under these approvals.
      requires: ["git.repository", "computer.execute"],
      // A Workflow step waits on the job by polling this same call.
      pending: true,
      input: appBuildStatusInput,
      output: appBuildView.nullable(),
      handler: async (input, context: BonsaiMethodContext, caller) => {
        if (caller.role !== "owner")
          throw new AppMethodRefusal(
            "forbidden",
            "Only the owner can do this.",
          );
        if (!context.env?.APPS)
          throw new AppMethodRefusal(
            "unavailable",
            "This server can't build Apps.",
          );
        const reply = await context.env.APPS.buildStatus(input);
        if (reply.status >= 400) refuseBindingReply(reply);
        const build = appBuildView.nullable().parse(reply.body);
        if (build === null) return null;
        return build.status === "running" ||
          (build.status === "succeeded" &&
            build.installation?.kind === "pending")
          ? pending(5_000)
          : build;
      },
    }),
    "apps.verifyBuild": defineAppMethod({
      description:
        "Wait for the build's boot gate and verify that its Release is the exact requested commit. A failed or mismatched build never installs.",
      effect: "read",
      requires: ["git.repository", "computer.execute"],
      pending: true,
      input: z.strictObject({
        jobId: z.string().min(1).max(256),
        sourceRevision: z.string().regex(/^git:[0-9a-f]{40}$/),
      }),
      output: z.strictObject({
        release: z.unknown(),
        summary: z.string().max(4000),
      }),
      present: {
        rows: resultRows,
        verb: "verified",
        row: ({ output }) => ({
          id: "apps.verifyBuild",
          title: "Release verified",
          detail: output.summary,
        }),
      },
      handler: async (input, context: BonsaiMethodContext, caller) => {
        if (caller.role !== "owner")
          throw new AppMethodRefusal(
            "forbidden",
            "Only the owner can do this.",
          );
        if (!context.env?.APPS)
          throw new AppMethodRefusal(
            "unavailable",
            "This server can't build Apps.",
          );
        const reply = await context.env.APPS.buildStatus({
          jobId: input.jobId,
        });
        if (reply.status >= 400) refuseBindingReply(reply);
        const build = appBuildView.nullable().parse(reply.body);
        if (build === null)
          throw new AppMethodRefusal("not_found", "Build not found");
        if (build.status === "running") return pending(5_000);
        if (build.status !== "succeeded" || build.release === null)
          throw new AppMethodRefusal(
            "invalid",
            failedBuildSentence(build.detail),
          );
        const release = S.decodeUnknownSync(releaseSchema)(build.release);
        if (release.artifact.provenance.sourceRevision !== input.sourceRevision)
          throw new AppMethodRefusal(
            "invalid",
            "The build's Release is not the requested commit",
          );
        return {
          release,
          summary:
            "Built " +
            release.releaseId +
            " of " +
            release.appId +
            " from " +
            input.sourceRevision,
        };
      },
    }),
    "apps.checkInstall": agentPrecheck(
      appInstallInput,
      () =>
        "Only the owner can install from Bonsai, never an Agent. For a gitTeam fork, use gitTeam.accept.",
    ),
    "apps.install": defineAppMethod({
      precheck: "apps.checkInstall",
      description:
        "Install a built Release at an installation id, or switch an already-live one onto it. Owner only.",
      effect: "write",
      label: "Install this App",
      pending: true,
      // The host grants its APPS operation only under these approvals.
      requires: ["git.repository", "computer.execute"],
      input: appInstallInput,
      output: z.unknown(),
      present: {
        rows: resultRows,
        verb: "installed",
        row: ({ input }) => ({
          id: "apps.install",
          title: "Release installed",
          detail: input.installationId,
        }),
      },
      handler: async (input, context: BonsaiMethodContext, caller) => {
        if (caller.role !== "owner")
          throw new AppMethodRefusal(
            "forbidden",
            "Only the owner can do this.",
          );
        if (!context.env?.APPS)
          throw new AppMethodRefusal(
            "unavailable",
            "This server can't install Apps.",
          );
        const reply = await context.env.APPS.select(input);
        if (reply.status === 202) return pending(5000);
        if (reply.status >= 400) refuseBindingReply(reply);
        return reply.body;
      },
    }),
    rebuildCopies: defineAppMethod({
      description:
        "Rebuild one page of local repository, Change, Graph, Commit and Files copies, within this frame's provider budget.",
      effect: "read",
      // Each page reads Git; the host scopes GIT to methods that declare it.
      requires: ["git.repository"],
      input: z.strictObject({
        cursor: z.string().nullable().default(null),
        /** Only this project's copies, with its forks and Changes. */
        repo: repo.optional(),
      }),
      output: copyRebuildPage,
      handler: (input, context) =>
        service.rebuildCopies(context.bonsai, input.cursor, input.repo),
    }),
    "repos.list": defineAppMethod({
      description:
        "List canonical repositories with their forks and recent push activity.",
      effect: "read",
      requires: [],
      input: z.strictObject({}),
      output: repoPage,
      present: {
        rows: resultRows,
        verb: "listed",
        row: ({ output }) => ({
          id: "repos.list",
          title: `Bonsai listed ${String(output.repos.length)} ${output.repos.length === 1 ? "repository" : "repositories"}`,
          detail: output.repos
            .slice(0, 5)
            .map((repo) => repo.name)
            .join(" · "),
        }),
      },
      handler: (_input, context) => ({
        repos: service.listRepos(context.bonsai),
      }),
    }),
    "repos.options": defineAppMethod({
      description: "Choose a repository from the saved canonical catalog.",
      effect: "read",
      requires: [],
      input: pickerOptionsInput,
      output: pickerOptionsPage,
      handler: (input, context) =>
        service.repositoryOptions(context.bonsai, input),
    }),
    "branches.options": defineAppMethod({
      description: "Choose a branch from a repository's ready saved refs.",
      effect: "read",
      requires: [],
      input: pickerOptionsInput,
      output: pickerOptionsPage,
      handler: (input, context) => service.branchOptions(context.bonsai, input),
    }),
    "repos.get": defineAppMethod({
      description:
        "Read one repository: default branch, refs, clone URL and forks.",
      effect: "read",
      requires: ["git.repository"],
      input: z.strictObject({ repo }),
      output: z.union([repoDetail, readCopyRebuilding]),
      handler: (input, context) =>
        readCopyResponse(() => getRepoDetail(context.bonsai, input.repo)),
    }),
    "repos.create": defineAppMethod({
      description: "Create a canonical repository. People only.",
      effect: "write",
      runsBeside: true,
      label: "Create a repository",
      requires: ["git.repository"],
      input: z.strictObject({
        name: z.string().regex(repoNamePattern),
        description: z.string().max(280).default(""),
        /** Commit a README as the first commit, so the repository has content. */
        readme: z.boolean().default(false),
      }),
      output: repoSummary,
      handler: (input, context, caller) =>
        service.createRepo(context.bonsai, callerActor(caller), input),
    }),
    "repos.delete": defineAppMethod({
      description:
        "Delete a repository and its provider content. Owner only; retry-safe.",
      effect: "write",
      label: "Delete this repository",
      requires: ["git.repository"],
      input: z.strictObject({ repo: gitRepositoryNameSchema }),
      output: repositoryDeletion,
      handler: (input, context, caller) =>
        service.deleteRepo(context.bonsai, caller, input.repo),
    }),
    "repos.fork": defineAppMethod({
      description:
        "Give the caller its own fork of a canonical repository (returns the existing one if present). Push work there, then ask a person to merge.",
      effect: "write",
      label: "Fork this repository",
      requires: ["git.repository"],
      input: z.strictObject({ repo }),
      output: repoSummary,
      handler: (input, context, caller) =>
        service.forkFor(context.bonsai, callerActor(caller), input.repo),
    }),
    "apps.checkFork": agentPrecheck(
      appForkInput,
      () =>
        "Only the owner can fork from Bonsai, never an Agent. Use gitTeam.fork: the fork it makes is already an App.",
    ),
    "apps.fork": defineAppMethod({
      precheck: "apps.checkFork",
      description:
        "Fork an App's published source into its own Team-owned App: a new Bonsai repository the owner edits and merges, registered as that App's build source. Owner only.",
      effect: "write",
      label: "Fork this App",
      // It records the fork as a Bonsai repository in this installation's Git.
      requires: ["git.repository"],
      input: appForkInput,
      output: z.strictObject({
        appId: z.string(),
        repository: z.string(),
      }),
      handler: async (input, context, caller) => {
        if (caller.role !== "owner")
          throw new AppMethodRefusal(
            "forbidden",
            "Only the owner can do this.",
          );
        if (!context.env?.APPS)
          throw new AppMethodRefusal(
            "unavailable",
            "This server can't fork App source.",
          );
        service.assertRepoName(input.name);
        const revision = service.repoRevision(context.bonsai, input.name);
        const result = await context.env.APPS.fork({
          platformAppId: input.appId,
          name: input.name,
        });
        const parsed = Schema.decodeUnknownSync(appSourceForkResultSchema)(
          result,
        );
        if (parsed.kind === "forked") {
          await service.recordAppFork(
            context.bonsai,
            callerActor(caller),
            {
              name: parsed.repository,
              description: `Source of ${parsed.appId}, forked from ${input.appId}`,
            },
            revision,
          );
          return { appId: parsed.appId, repository: parsed.repository };
        }
        const status = appSourceForkRefusals[parsed.code].status;
        throw new AppMethodRefusal(
          status === 403
            ? "forbidden"
            : status === 409
              ? "conflict"
              : status === 400
                ? "invalid"
                : "unavailable",
          parsed.message,
        );
      },
    }),
    "files.tree": defineAppMethod({
      description: "List one directory of a repository at a ref.",
      effect: "read",
      requires: ["git.repository"],
      input: z.strictObject({ repo, ref, path }),
      output: z.union([treeListing, readCopyRebuilding]),
      handler: (input, context) =>
        readCopyResponse(() => service.listTree(context.bonsai, input)),
    }),
    "files.list": defineAppMethod({
      description:
        "List every path in a repository at a ref (directories end with /).",
      effect: "read",
      requires: ["git.repository"],
      input: z.strictObject({ repo, ref }),
      output: z.union([fileList, readCopyRebuilding]),
      handler: (input, context) =>
        readCopyResponse(() => service.listFiles(context.bonsai, input)),
    }),
    "files.read": defineAppMethod({
      description:
        "Read one file at a ref; text is null for binary or very large files.",
      effect: "read",
      requires: ["git.repository"],
      input: z.strictObject({ repo, ref, path: z.string().min(1).max(4096) }),
      output: z.union([fileContent, readCopyRebuilding]),
      handler: (input, context, caller) =>
        readCopyResponse(async () => {
          const file = await service.readFile(context.bonsai, input);
          if (caller.actor.kind !== "member" || caller.workflow !== undefined)
            return file;
          const lane = actorLane(caller.actor);
          const key = {
            repo: input.repo,
            branch: input.ref.replace(/^refs\/heads\//u, ""),
            path: input.path,
          };
          const version = context.bonsai.state.fileEdits.revision(lane, key);
          const pending = context.bonsai.state.fileEdits.pending(lane, key);
          return pending === undefined
            ? { ...file, version }
            : { ...file, version, pending };
        }),
    }),
    "files.save": defineAppMethod({
      description:
        "Save bounded text as a private member row with revision CAS; eligible edits sync in the background.",
      effect: "write",
      label: "Save this file",
      requires: ["git.repository"],
      input: fileSaveInput,
      output: fileSaveResult,
      handler: async (input, context, caller) =>
        saveFileEdit(
          context.bonsai,
          caller,
          input,
          mayEnqueueBackground(caller)
            ? await fileBackgroundRuntime(context.bonsai, caller)
            : null,
        ),
    }),
    "files.sync": defineAppMethod({
      description:
        "Retry eligible failed edits and report this member's saved-file status; background sync owns Git work.",
      effect: "write",
      label: "Sync your saved files",
      requires: ["git.repository"],
      input: z.strictObject({}),
      output: fileSyncResult,
      handler: async (_input, context, caller) =>
        syncFileEdits(
          context.bonsai,
          caller,
          await fileBackgroundRuntime(context.bonsai, caller),
        ),
    }),
    "files.discard": defineAppMethod({
      description:
        "Discard only this caller's saved file revision and reload Git's text.",
      effect: "write",
      label: "Discard your saved file changes",
      requires: ["git.repository"],
      input: fileDiscardInput,
      output: fileDiscardResult,
      handler: (input, context, caller) => {
        assertOrdinaryFileMember(caller);
        return context.bonsai.state.fileEdits.discard(
          actorLane(caller.actor),
          input,
        );
      },
    }),
    "files.unsaved": defineAppMethod({
      description:
        "Files on a branch that another member saved but may no longer save here; name a path to read the text.",
      effect: "read",
      requires: ["git.repository"],
      input: unsavedFilesInput,
      output: unsavedFiles,
      handler: (input, context, caller) =>
        readUnsavedFiles(context.bonsai, caller, input),
    }),
    "files.settleUnsaved": defineAppMethod({
      description:
        "Save another member's refused file as this member's own, or throw it away.",
      effect: "write",
      label: "Decide about a file that wasn't saved",
      requires: ["git.repository"],
      input: unsavedFileInput,
      output: unsavedFileResult,
      handler: async (input, context, caller) =>
        settleUnsavedFile(
          context.bonsai,
          caller,
          input,
          mayEnqueueBackground(caller)
            ? await fileBackgroundRuntime(context.bonsai, caller)
            : null,
        ),
    }),
    "issues.read": defineAppMethod({
      description: "Read the Markdown issue files under issues/ at a ref.",
      effect: "read",
      requires: ["git.repository"],
      input: z.strictObject({ repo, ref }),
      output: issueFiles,
      handler: (input, context) =>
        service.readIssueFiles(context.bonsai, input),
    }),
    "commits.list": defineAppMethod({
      description:
        "List recent commits on a ref with the agent that pushed each.",
      effect: "read",
      requires: ["git.repository"],
      input: z.strictObject({ repo, ref, ...readCopyPageInput.shape }),
      output: z.union([commitPage, readCopyRebuilding]),
      handler: (input, context) =>
        readCopyResponse(() => service.listCommits(context.bonsai, input)),
    }),
    "commits.get": defineAppMethod({
      description: "Read one commit and its diff against its first parent.",
      effect: "read",
      requires: ["git.repository"],
      input: z.strictObject({
        repo,
        hash: z.string().regex(/^[0-9a-f]{40}$/u),
      }),
      output: z.union([commitDetail, readCopyRebuilding]),
      handler: (input, context) =>
        readCopyResponse(() => service.getCommitDetail(context.bonsai, input)),
    }),
    "graph.get": defineAppMethod({
      description:
        "The network: every branch and agent fork as lanes with their commits.",
      effect: "read",
      requires: ["git.repository"],
      input: z.strictObject({ repo }),
      output: z.union([graph, readCopyRebuilding]),
      handler: (input, context) =>
        readCopyResponse(() => service.buildGraph(context.bonsai, input.repo)),
    }),
    "changes.counts": defineAppMethod({
      description:
        "Count stored Changes by state without loading their review details.",
      effect: "read",
      requires: ["git.repository"],
      input: z.strictObject({ repo }),
      output: changeCounts,
      handler: (input, context) => changes.counts(context.bonsai, input.repo),
    }),
    "changes.list": defineAppMethod({
      description:
        "Stored proposals for a canonical repository, with pinned review status. The open filter includes merging Changes.",
      effect: "read",
      requires: ["git.repository"],
      input: z.strictObject({
        repo,
        ...readCopyPageInput.shape,
        state: z.enum(["open", "merging", "merged", "closed"]).optional(),
      }),
      output: z.union([changePage, readCopyRebuilding]),
      handler: (input, context, caller) =>
        readCopyResponse(() =>
          changes.changes(
            context.bonsai,
            callerActor(caller),
            input.repo,
            input.state,
            { limit: input.limit, after: input.after },
          ),
        ),
    }),
    "changes.get": defineAppMethod({
      description:
        "Read a numbered Change, pinned diff and review facts; push fixes on checks-failed.",
      effect: "read",
      requires: ["git.repository"],
      input: z.strictObject({ repo, number: z.number().int().positive() }),
      output: z.union([changeDetail, readCopyRebuilding]),
      handler: (input, context, caller) =>
        readCopyResponse(() =>
          changes.change(
            context.bonsai,
            callerActor(caller),
            input.repo,
            input.number,
          ),
        ),
    }),
    "changes.open": defineAppMethod({
      description:
        "Open a proposal from your source branch; pushes of new fork work also open Changes.",
      effect: "write",
      label: "Open a change proposal",
      requires: ["git.repository"],
      input: z.strictObject({
        repo,
        sourceRef: ref,
        targetRef: z.string().min(1).max(256).optional(),
        title: z.string().min(1).max(200).optional(),
        body: z.string().max(20_000).optional(),
      }),
      output: changeRecord,
      handler: (input, context, caller) =>
        changes.openChange(
          context.bonsai,
          callerActor(caller),
          input,
          caller.idempotencyKey,
        ),
    }),
    "changes.comments": defineAppMethod({
      description:
        "Read comments in posting order, including older heads and resolved threads; continue with next.",
      effect: "read",
      requires: ["git.repository"],
      input: z.strictObject({
        repo,
        number: z.number().int().positive(),
        after: z.number().int().nonnegative().default(0),
        limit: z.number().int().min(1).max(100).default(50),
      }),
      output: commentPage,
      handler: (input, context) => {
        const rows = context.bonsai.state.comments(
          input.repo,
          input.number,
          input.after,
          input.limit + 1,
        );
        const comments = rows.slice(0, input.limit);
        return rows.length > input.limit
          ? { comments, next: comments.at(-1)?.id }
          : { comments };
      },
    }),
    "changes.comment": defineAppMethod({
      description:
        "Post a comment on the exact head, optionally on a diff line or as a reply to an unresolved thread. Agents can comment.",
      effect: "write",
      label: "Comment on this change",
      requires: ["git.repository"],
      input: commentInput,
      output: commentResult,
      handler: (input, context, caller) =>
        reviews.commentChange(
          context.bonsai,
          callerActor(caller),
          input,
          caller.idempotencyKey,
        ),
    }),
    "changes.resolveComment": defineAppMethod({
      description:
        "Resolve a top-level thread as its author or a person maintainer, checking the displayed Change head.",
      effect: "write",
      label: "Resolve this review thread",
      requires: ["git.repository"],
      input: z.strictObject({
        repo,
        number: z.number().int().positive(),
        head: gitSha1Schema,
        commentId: z.number().int().positive(),
      }),
      output: commentResult,
      handler: (input, context, caller) =>
        reviews.resolveComment(
          context.bonsai,
          callerActor(caller),
          input,
          caller.idempotencyKey,
        ),
    }),
    "changes.requestChanges": defineAppMethod({
      description:
        "Request changes on the displayed head as an eligible human reviewer. A new push clears the block; the review remains in history.",
      effect: "write",
      label: "Request changes",
      requires: ["git.repository"],
      input: z.strictObject({
        repo,
        number: z.number().int().positive(),
        head: gitSha1Schema,
        body: commentInput.shape.body,
      }),
      output: commentResult,
      handler: (input, context, caller) =>
        reviews.requestChanges(
          context.bonsai,
          callerActor(caller),
          input,
          caller.idempotencyKey,
        ),
    }),
    "changes.approve": defineAppMethod({
      description:
        "Approve the exact proposed head if you did not open or author it, or as your Team's only member. Agents report reviews as checks.",
      effect: "write",
      label: "Approve this change",
      requires: ["git.repository"],
      input: z.strictObject({
        repo,
        number: z.number().int().positive(),
        head: gitSha1Schema,
      }),
      output: approvalResult,
      handler: (input, context, caller) =>
        reviews.approveChange(
          context.bonsai,
          callerActor(caller),
          input,
          caller.idempotencyKey,
        ),
    }),
    sync: defineAppMethod({
      description:
        "Continue this member's pending writes after fresh host admission.",
      effect: "write",
      label: "Sync your pending changes",
      // The continuation covers every write's requirements (apps.build's
      // computer.execute included); it only replays queued Git writes.
      requires: [
        "git.repository",
        "computer.execute",
        "workflow.run",
        "workflow.publish",
      ],
      input: z.strictObject({}),
      output: z.strictObject({ more: z.boolean() }),
      handler: (_input, context, caller) =>
        syncBackground(context.bonsai, caller, context.env?.BACKGROUND),
    }),
    "changes.merge": defineAppMethod({
      description:
        "A person maintainer merges the exact reviewed head; eligible Merge counts as approval. Failing or pending checks block it.",
      effect: "write",
      label: "Merge this change",
      requires: ["git.repository"],
      input: z.strictObject({
        repo,
        number: z.number().int().positive(),
        head: gitSha1Schema,
      }),
      output: mergeResult,
      handler: async (input, context, caller) =>
        mayEnqueueBackground(caller)
          ? queueMergeChange(
              context.bonsai,
              caller,
              input,
              await backgroundRuntime(context.bonsai, caller),
            )
          : mergeChange(
              context.bonsai,
              callerActor(caller),
              input,
              caller.idempotencyKey,
            ),
    }),
    "checks.request": defineAppMethod({
      description:
        "Request checks at this head; the emitted event ID is the real attempt identity for every report from that trigger.",
      effect: "write",
      label: "Request checks on this change",
      requires: ["git.repository"],
      input: z.strictObject({
        repo,
        number: z.number().int().positive(),
        head: gitSha1Schema,
        names: z.array(z.string().min(1).max(100)).optional(),
      }),
      output: checkRequestResult,
      handler: (input, context, caller) =>
        reviews.requestChecks(
          context.bonsai,
          callerActor(caller),
          input,
          caller.idempotencyKey,
        ),
    }),
    "checks.report": defineAppMethod({
      description:
        "Report a check for the triggering Change event ID. Use its actual eventId as attemptId; runUrl is optional and supplied only for a real run link. Old attempts and conflicting terminal reports settle without overwriting.",
      effect: "write",
      label: "Report a check result",
      requires: ["git.repository"],
      input: z.strictObject({
        repo,
        number: z.number().int().positive(),
        head: gitSha1Schema,
        name: z.string().min(1).max(100),
        status: z.enum(["queued", "running", "passed", "failed"]),
        attemptId: z.string().min(1).max(512),
        runUrl: z.url().optional(),
        summary: z.string().max(4000).optional(),
      }),
      output: checkReportResult,
      handler: (input, context, caller) =>
        reviews.reportCheck(
          context.bonsai,
          callerActor(caller),
          input,
          caller.idempotencyKey,
        ),
    }),
    "changes.close": defineAppMethod({
      description: "Close your proposal or a proposal you maintain.",
      effect: "write",
      label: "Close this change",
      requires: ["git.repository"],
      input: z.strictObject({ repo, number: z.number().int().positive() }),
      output: policyDecision,
      handler: (input, context, caller) =>
        changes.closeChange(
          context.bonsai,
          callerActor(caller),
          input.repo,
          input.number,
          caller.idempotencyKey,
        ),
    }),
    "activity.list": defineAppMethod({
      description:
        "Recent activity, newest first; pass after to receive only newer events.",
      effect: "read",
      requires: [],
      input: z.strictObject({
        repo: repo.nullable().default(null),
        limit: z.number().int().min(1).max(200).default(60),
        after: z.number().int().min(0).default(0),
      }),
      output: activityPage,
      handler: (input, context) => ({
        events: service.listActivity(context.bonsai, input),
      }),
    }),
    "actors.list": defineAppMethod({
      description: "Everyone Bonsai has seen act, with their colour slot.",
      effect: "read",
      requires: [],
      input: z.strictObject({}),
      output: agentPage,
      handler: (_input, context, caller) => {
        const me = callerActor(caller);
        return {
          agents: context.bonsai.state
            .actors()
            .map((agent) =>
              agent.kind === "human" && agent.name === me.name
                ? { ...agent, you: true as const }
                : agent,
            ),
        };
      },
    }),
  },
});

/** Deliver one pending page after a write; reads never acquire the event sink. */
function withOutbox(
  method: AppBackendMethod<BonsaiMethodContext>,
): AppBackendMethod<BonsaiMethodContext> {
  if (method.policy.effect !== "write") return method;
  return {
    ...method,
    policy: {
      ...method.policy,
      requires: [...method.policy.requires, "app.events.emit"],
    },
    call: async (input, context, caller) => {
      const result = await method.call(input, context, caller);
      await drainOutbox(
        context.bonsai,
        method.policy.runsBeside === true ? { push: null } : undefined,
      );
      return result;
    },
  };
}

export const appBackend = defineAppBackend<BonsaiMethodContext>({
  app: "bonsai",
  gills: [openChangesGill, recentCommitsGill],
  sync: { method: "sync" },
  events: definition.events,
  methods: Object.fromEntries(
    Object.entries(definition.methods).map(([name, method]) => [
      name,
      withOutbox(method),
    ]),
  ),
});
