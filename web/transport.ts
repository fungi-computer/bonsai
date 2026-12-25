/**
 * How the UI reaches Bonsai's App methods: agar's `app.methods` capability
 * through the host's admitted method route. Only the host attributes a call.
 */
import { appsOpen, type AppRoleChoice } from "@fungi.computer/agar/apps";
import { AppError, type AppRoot } from "@fungi.computer/agar";
import { describeAppError } from "@fungi.computer/agar/errors";
import { appMethods } from "@fungi.computer/agar/backend";
import { appStorage, type AppStorage } from "@fungi.computer/agar/storage";
import type * as z from "zod";
import { errorBody, jsonValue, type JsonValue } from "../shared/contract.js";
import {
  readCopyRebuilding,
  copyRebuildPage,
  copyRebuildScope,
  filesNavigateIntent,
  filesRole,
} from "@fungi.computer/agar/roles/files";

export class ApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
  ) {
    super(message);
  }
}

export type Connection = Readonly<{
  commands?: AppRoot["commands"];
  capabilities: AppRoot["capabilities"];
  /** The host's permission request, when this host can ask on Bonsai's behalf. */
  ui?: Pick<AppRoot["ui"], "requestAppPermissions"> | undefined;
}>;

let connection: Connection | null = null;

/** Remember the host connection Agar Browser's mountApp handed over (null outside a host). */
export function connect(app: Connection | null): void {
  connection = app;
}

/** This person's own App storage; null on a host that keeps none. */
export function personStorage(): AppStorage | null {
  return connection?.capabilities.has(appStorage) === true
    ? connection.capabilities.require(appStorage)
    : null;
}

/** What the person answered when Bonsai asked the host for Git access. */
export type GitAccessOutcome =
  "granted" | "declined" | "customize" | "unavailable";

/** Ask the host's consent sheet for the rights Bonsai's writes need. */
export async function requestGitAccess(): Promise<GitAccessOutcome> {
  const ui = connection?.ui;
  if (ui === undefined) return "unavailable";
  return ui.requestAppPermissions({
    git: ["git.repository"],
    events: ["app.events.emit"],
  });
}

/** A write the host refused because Bonsai has not been given that permission. */
export function isPermissionDenied(error: Error): boolean {
  return error instanceof ApiError && error.status === 403;
}

/** The Team's files-role App as the shell's role routing names it; null hides the entry. */
export async function filesEditor(): Promise<AppRoleChoice> {
  if (!connection?.capabilities.has(appsOpen)) return null;
  return connection.capabilities.require(appsOpen).role(filesRole);
}

/** Open the file in whichever App the Team chose for the files role. */
export async function editInFilesEditor(
  repository: string,
  branch: string,
  path: string,
): Promise<void> {
  if (connection === null)
    throw new ApiError(503, "Open Bonsai from an App host");
  await connection.capabilities.require(appsOpen).open({
    role: filesRole,
    intent: filesNavigateIntent({ repository, branch, path }),
  });
}

/** Call one App method and parse its result against the shared contract. */
export async function callMethod<S extends z.ZodType>(
  method: string,
  input: JsonValue,
  schema: S,
): Promise<z.infer<S>> {
  if (connection === null)
    throw new ApiError(503, "Open Bonsai from an App host such as Oyster");
  // The host applies each method's effect and supplies caller identity.
  const capabilities = connection.capabilities;
  const ask = async () => {
    try {
      return await capabilities
        .require(appMethods)
        .call(method, JSON.stringify(input));
    } catch (error) {
      if (error instanceof AppError && error.code === "CAPABILITY_DENIED")
        throw new ApiError(403, describeAppError(error).message);
      throw error;
    }
  };
  let result = await ask();
  let cursor: string | null = null;
  while (readCopyRebuilding.safeParse(result).success) {
    ({ cursor } = await callMethod(
      "rebuildCopies",
      { ...copyRebuildScope(input), cursor },
      copyRebuildPage,
    ));
    // One page may be all this read waited for.
    result = await ask();
  }
  const failure = errorBody.safeParse(result);
  if (failure.success) throw new ApiError(400, failure.data.error);
  return schema.parse(jsonValue.parse(result));
}

/** The current repository window's command host. */
export function repositoryCommands() {
  return connection?.commands;
}
