/** Bonsai's data hooks: every call is an App method, parsed at this boundary. */
import {
  skipToken,
  useQuery,
  useQueryClient,
  useQueries,
  useInfiniteQuery,
  type InfiniteData,
  type QueryKey,
} from "@tanstack/react-query";
import { useEffect, useRef, useState } from "react";
import {
  activityPage,
  approvalResult,
  policyDecision,
  agentPage,
  changeDetail,
  changePage,
  changeCounts,
  commitDetail,
  graph,
  issueFiles,
  mergeResult,
  repoDetail,
  repoPage,
  repoSummary,
  type Activity,
  type Change,
  type ChangePage,
  checkRequestResult,
  unsavedFiles,
} from "../shared/contract.js";
import {
  fileContent,
  fileList,
  commitPage,
  type CommitPage,
} from "@fungi.computer/agar/roles/files";
import { ApiError, callMethod, filesEditor } from "./transport.js";

export { ApiError };

/** The Team's files-role App, re-asked as the shell's role choice may change. */
export const useFilesEditor = () =>
  useQuery({ queryKey: ["role", "files"], queryFn: filesEditor });

export const useRepos = () =>
  useQuery({
    queryKey: ["repos"],
    queryFn: () => callMethod("repos.list", {}, repoPage),
  });

/** Create a repository; a README is committed first when asked for. */
export function createRepository(input: { name: string; readme: boolean }) {
  return callMethod(
    "repos.create",
    { name: input.name, readme: input.readme },
    repoSummary,
  );
}

export const useAgents = () =>
  useQuery({
    queryKey: ["agents"],
    queryFn: () => callMethod("actors.list", {}, agentPage),
  });

export const useRepo = (name: string | null) =>
  useQuery({
    queryKey: ["repo", name],
    enabled: name !== null,
    queryFn:
      name === null
        ? skipToken
        : () => callMethod("repos.get", { repo: name }, repoDetail),
  });

export const useFile = (name: string, ref: string, path: string | null) =>
  useQuery({
    queryKey: ["blob", name, ref, path],
    queryFn: () =>
      callMethod(
        "files.read",
        { repo: name, ref, path: path ?? "" },
        fileContent,
      ),
    enabled: path !== null,
    refetchInterval: (query) =>
      query.state.data?.pending?.state === "pending" ? 1000 : false,
  });

/** Other members' saves on this branch that did not reach Git. */
export const useUnsavedFiles = (name: string, ref: string, enabled: boolean) =>
  useQuery({
    queryKey: ["unsaved", name, ref],
    queryFn: () =>
      callMethod("files.unsaved", { repo: name, branch: ref }, unsavedFiles),
    enabled,
  });

export const useFiles = (name: string, ref: string, enabled = true) =>
  useQuery({
    queryKey: ["files", name, ref],
    queryFn: () => callMethod("files.list", { repo: name, ref }, fileList),
    enabled,
  });

export const useIssueFiles = (name: string, ref: string) =>
  useQuery({
    queryKey: ["issues", name, ref],
    queryFn: () => callMethod("issues.read", { repo: name, ref }, issueFiles),
  });

export const useChangeCounts = (repo: string) =>
  useQuery({
    queryKey: ["changes", repo, "counts"],
    queryFn: () => callMethod("changes.counts", { repo }, changeCounts),
  });

export const useChanges = (name: string) =>
  useQuery({
    queryKey: ["changes", name],
    queryFn: () => callMethod("changes.list", { repo: name }, changePage),
  });

export const useChange = (repo: string, number: number) =>
  useQuery({
    queryKey: ["change", repo, number],
    queryFn: () => callMethod("changes.get", { repo, number }, changeDetail),
  });

export function mergeChange(repo: string, number: number, head: string) {
  return callMethod("changes.merge", { repo, number, head }, mergeResult);
}

export function approveChange(repo: string, number: number, head: string) {
  return callMethod("changes.approve", { repo, number, head }, approvalResult);
}

export function closeChange(repo: string, number: number) {
  return callMethod("changes.close", { repo, number }, policyDecision);
}

export const useCommit = (name: string, hash: string) =>
  useQuery({
    queryKey: ["commit", name, hash],
    queryFn: () =>
      callMethod("commits.get", { repo: name, hash }, commitDetail),
    staleTime: Number.POSITIVE_INFINITY,
  });

export const useGraph = (name: string, enabled = true) =>
  useQuery({
    queryKey: ["graph", name],
    queryFn: () => callMethod("graph.get", { repo: name }, graph),
    enabled,
  });

export const useEvents = (repo: string | null, enabled = true) =>
  useQuery({
    queryKey: ["events", repo],
    enabled,
    queryFn: () =>
      callMethod("activity.list", { repo, limit: 60 }, activityPage),
  });

export type LiveState = Readonly<{
  connected: boolean;
  error: string | null;
  /** Event ids that arrived while this page was open, for entrance motion. */
  fresh: ReadonlySet<number>;
}>;

const POLL_MS = 2500;
const IDLE_POLL_MS = 5000;

function touches(event: Activity, key: readonly unknown[]): boolean {
  const [kind, repo, number] = key;
  const family = event.repo.split("--")[0] ?? event.repo;
  if (kind === "events")
    return repo === null || repo === family || repo === event.repo;
  if (kind === "repos") return true;
  if (kind === "agents")
    return (
      event.type === "push" ||
      event.type === "fork" ||
      event.type === "repo.created"
    );
  if ("change" in event.data) {
    const change = event.data.change;
    if (kind === "change")
      return repo === change.repo && number === change.number;
    if (kind === "changes") return repo === change.repo;
  }
  if (event.type === "push" || event.type === "merge") {
    if (kind === "change") return repo === event.repo;
    if (kind === "graph" || kind === "changes") return repo === family;
    if (
      kind === "repo" ||
      kind === "files" ||
      kind === "commits" ||
      kind === "blob" ||
      kind === "issues"
    )
      return repo === event.repo;
  }
  if (event.type === "fork") {
    if (kind === "graph" || kind === "repo")
      return repo === family || repo === event.data.fork;
  }
  return false;
}

/** Follow new activity and refresh whatever it touches. */
export function useLive(): LiveState {
  const client = useQueryClient();
  const [connected, setConnected] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fresh, setFresh] = useState<ReadonlySet<number>>(new Set());
  const cursor = useRef<number | null>(null);
  useEffect(() => {
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    let inFlight = false;
    const canPoll = () => !stopped && !document.hidden;
    const tick = async () => {
      if (!canPoll() || inFlight) return;
      inFlight = true;
      let delay = POLL_MS;
      try {
        const page = await callMethod(
          "activity.list",
          { repo: null, limit: 50, after: cursor.current ?? 0 },
          activityPage,
        );
        if (stopped) return;
        setConnected(true);
        setError(null);
        const newest = page.events[0]?.id;
        if (newest === undefined) delay = IDLE_POLL_MS;
        if (cursor.current === null) cursor.current = newest ?? 0;
        else if (newest !== undefined) {
          cursor.current = newest;
          const arrived: Activity[] = page.events;
          setFresh(
            (current) =>
              new Set([...current, ...arrived.map((event) => event.id)]),
          );
          void client.invalidateQueries({
            predicate: (query) =>
              arrived.some((event) => touches(event, query.queryKey)),
          });
        }
      } catch {
        if (stopped) return;
        setConnected(false);
        setError("Live updates are unavailable. Retrying…");
      }
      inFlight = false;
      if (canPoll()) timer = setTimeout(() => void tick(), delay);
    };
    const onVisibilityChange = () => {
      if (timer !== undefined) clearTimeout(timer);
      if (!document.hidden) void tick();
    };
    document.addEventListener("visibilitychange", onVisibilityChange);
    void tick();
    return () => {
      stopped = true;
      document.removeEventListener("visibilitychange", onVisibilityChange);
      if (timer !== undefined) clearTimeout(timer);
    };
  }, [client]);
  return { connected, error, fresh };
}

/** The first page from every canonical repository, including completed work. */
export function useQueue() {
  const repos = useRepos();
  const queries = useQueries({
    queries: (repos.data?.repos ?? []).map((repo) => ({
      queryKey: ["changes", repo.name],
      queryFn: () =>
        callMethod("changes.list", { repo: repo.name }, changePage),
    })),
  });
  return {
    data: queries.flatMap((query) => query.data?.changes ?? []),
    isPending: repos.isPending || queries.some((query) => query.isPending),
    error:
      repos.error ??
      queries.find((query) => query.error !== null)?.error ??
      null,
    refetch: async () => {
      await repos.refetch();
      await Promise.all(queries.map((query) => query.refetch()));
    },
  };
}

type ChangePageInput = { repo: string; state: Change["state"]; after?: string };

/** Retain the backend cursor and state in the cache entry they belong to. */
export function useChangePages(repo: string, state: Change["state"]) {
  return useInfiniteQuery<
    ChangePage,
    Error,
    InfiniteData<ChangePage>,
    QueryKey,
    string | undefined
  >({
    queryKey: ["changes", repo, "pages", state],
    initialPageParam: undefined,
    queryFn: ({ pageParam }) => {
      const input: ChangePageInput = { repo, state };
      if (pageParam !== undefined) input.after = pageParam;
      return callMethod("changes.list", input, changePage);
    },
    getNextPageParam: (last) => last.next,
  });
}

/** Request checks for exactly the head the caller reviewed. */
export function requestChecks(repo: string, number: number, head: string) {
  return callMethod(
    "checks.request",
    { repo, number, head },
    checkRequestResult,
  );
}

type CommitPageInput = {
  repo: string;
  ref: string;
  limit: number;
  after?: string;
};

/** The provider's cursor is opaque; each branch owns its paged history. */
export function useCommitPages(repo: string, ref: string, enabled = true) {
  return useInfiniteQuery<
    CommitPage,
    Error,
    InfiniteData<CommitPage>,
    QueryKey,
    string | undefined
  >({
    queryKey: ["commits", repo, ref],
    enabled,
    initialPageParam: undefined,
    queryFn: ({ pageParam }) => {
      const input: CommitPageInput = { repo, ref, limit: 100 };
      if (pageParam !== undefined) input.after = pageParam;
      return callMethod("commits.list", input, commitPage);
    },
    getNextPageParam: (page) => page.next,
  });
}
