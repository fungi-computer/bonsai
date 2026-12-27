/** Apply host-attested repository reach before Bonsai reads local copies or Git. */
import * as z from "zod";
import { AppMethodRefusal } from "@fungi.computer/agar/backend-definition";
import {
  defineAppBackend,
  presentMethodName,
  type AppBackendMethod,
} from "@fungi.computer/agar/backend-definition";
import { appBackend } from "./methods.js";
import { callerRepositoryScope } from "@fungi.computer/puffball/app-method-runtime";

const coordinates = z.object({
  repo: z.string().nullable().optional(),
  number: z.number().optional(),
  params: z.object({ repo: z.string().optional() }).optional(),
});

// Methods without repository coordinates explicitly retain their owner/member
// gates. A new method cannot accidentally inherit repository-scoped authority.
const scopedMethods = new Set([
  "repos.list",
  "repos.options",
  "repos.get",
  "repos.fork",
  "branches.options",
  "files.tree",
  "files.list",
  "files.read",
  "issues.read",
  "commits.list",
  "commits.get",
  "graph.get",
  "changes.list",
  "changes.counts",
  "changes.get",
  "changes.open",
  "changes.approve",
  "changes.comment",
  "changes.requestChanges",
  "changes.comments",
  "changes.resolveComment",
  "changes.merge",
  "changes.close",
  "checks.request",
  "checks.report",
  "activity.list",
  "actors.list",
  "rebuildCopies",
]);

/** The same methods, schemas and pinned digests, with a request-local state view. */
export const scopedAppBackend = defineAppBackend<
  Parameters<typeof appBackend.call>[2]
>({
  ...appBackend,
  methods: Object.fromEntries(
    Object.entries(appBackend.methods)
      // Agar regenerates this pure result projection from the wrapped methods.
      .filter(([name]) => name !== presentMethodName)
      .map(([name, method]) => [
        name,
        {
          ...method,
          call: async (
            ...args: Parameters<
              AppBackendMethod<Parameters<typeof appBackend.call>[2]>["call"]
            >
          ) => {
            const [input, context, caller] = args;
            const scope = callerRepositoryScope(caller);
            if (scope === undefined) return method.call(input, context, caller);
            if (!scopedMethods.has(name))
              throw new AppMethodRefusal(
                "forbidden",
                "This method isn't available to a repository-scoped key",
              );
            const parsed = coordinates.parse(method.input.parse(input));
            const state = context.bonsai.state.forKey(scope);
            // Do this first: foreign and missing change IDs have the same cause,
            // even when a caller probes a repository outside its grant.
            if (
              parsed.number !== undefined &&
              parsed.repo !== undefined &&
              parsed.repo !== null
            )
              state.assertKeyChange(
                parsed.repo,
                parsed.number,
                method.policy.effect,
              );
            const repository = parsed.repo ?? parsed.params?.repo;
            if (
              repository !== undefined &&
              !context.bonsai.state.keyMayReach(scope, repository)
            )
              throw new AppMethodRefusal(
                "forbidden",
                "This key can't use that repository",
              );
            return method.call(
              input,
              { ...context, bonsai: { ...context.bonsai, state } },
              caller,
            );
          },
        },
      ]),
  ),
});
