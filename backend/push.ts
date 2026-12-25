import type { AppGitPushFact } from "@fungi.computer/agar/git";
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
): Promise<void> {
  await observePush(bonsai, fact);
  const main = fact.updates.find(({ ref }) => ref === "refs/heads/main");
  // A late push must not build old code over what a newer one built.
  if (
    main !== undefined &&
    !(await pushOvertaken(bonsai, fact.repository, main))
  )
    await startBuildWorkflow(env, fact);
}
