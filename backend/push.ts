import { ReadCopyBudgetExceeded } from "@fungi.computer/agar/read-copy";
import type {
  AppGitPushFact,
  AppGitPushOutcome,
} from "@fungi.computer/agar/git";
import {
  startBuildWorkflow,
  type BuildWorkflowBindings,
} from "./build-workflow.js";
import { observePush, pushOvertaken, type Bonsai } from "./service.js";

/** Take in one push the host accepted, and build what it changed where pushes may. */
export async function receivePush(
  bonsai: Bonsai,
  env: BuildWorkflowBindings,
  fact: AppGitPushFact,
): Promise<AppGitPushOutcome> {
  try {
    const observed = await observePush(bonsai, fact);
    if (observed === "overtaken")
      return {
        kind: "again",
        reason: "Other pushes to this project kept landing first.",
      };
    if (observed === "being-created")
      return {
        kind: "again",
        reason: `The project ${fact.repository} is still being created.`,
      };
    const main = fact.updates.find(({ ref }) => ref === "refs/heads/main");
    // A late push must not build old code over what a newer one built.
    if (
      main !== undefined &&
      !(await pushOvertaken(bonsai, fact.repository, main))
    )
      await startBuildWorkflow(env, fact);
    // Its next delivery asks for the same build, which the host starts once.
    return observed === "owes-events"
      ? {
          kind: "again",
          reason: "The push is taken in, but not all its events were accepted.",
        }
      : undefined;
  } catch (cause) {
    if (!(cause instanceof ReadCopyBudgetExceeded)) throw cause;
    return {
      kind: "again",
      reason:
        "The push is being taken in; completed Git reads are saved for its next round.",
    };
  }
}
