import { useEffect } from "react";
import {
  useChrome,
  type ChromeParts,
  type ChromeCrumb,
} from "@fungi.computer/agar/react";
import { inspectIssueTree } from "@fungi.computer/issues";
import { gitCommands } from "./git-commands.js";
import type { RepoDetail } from "../shared/contract.js";
import { useIssueFiles, useRepos } from "./api.js";
import { reportCaughtError } from "./parts.js";
import { href, useRouter, type Route } from "./router.js";

function copyClone(command: string) {
  navigator.clipboard.writeText(command).catch(reportCaughtError);
}

const sections = [
  ["code", "Code", "c"],
  ["commits", "History", "h"],
  ["changes", "Changes", "x"],
  ["issues", "Issues", "i"],
  ["activity", "Activity", "a"],
] as const;

/** Register the repository path before a page adds its Change or issue crumb. */
export function useRepositoryChrome(
  current: Extract<Route, { page: "repo" | "change" | "commit" }>,
  detail: RepoDetail | undefined,
  forkRepo?: string,
  changes = detail?.repo.openChanges ?? 0,
) {
  const route: Extract<Route, { page: "repo" }> =
    current.page === "repo"
      ? current
      : {
          page: "repo",
          repo: current.repo,
          tab: current.page === "change" ? "changes" : "commits",
          ref: null,
          path: "",
          file: null,
        };
  const { go } = useRouter();
  // Absent where no command would work, so no button promises one.
  const clone = detail
    ? (gitCommands(detail.cloneUrl, detail.defaultBranch)?.clone ?? null)
    : null;
  const repos = useRepos();
  const files = useIssueFiles(
    route.repo,
    route.ref ?? detail?.defaultBranch ?? "main",
  );
  const issues = files.data
    ? inspectIssueTree(files.data.files).frontier.length
    : 0;
  const navigate = (tab: Extract<Route, { page: "repo" }>["tab"]) => {
    go(href({ ...route, tab, file: null, path: "" }));
  };
  useEffect(() => {
    let chordAt = 0;
    const keydown = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.ctrlKey ||
        event.metaKey ||
        event.altKey ||
        event.repeat
      )
        return;
      if (
        event.target instanceof HTMLElement &&
        (event.target.isContentEditable ||
          event.target.closest("input,textarea,select,[role=textbox]"))
      )
        return;
      const key = event.key.toLowerCase();
      const section = sections.find((item) => item[2] === key);
      if (chordAt && Date.now() - chordAt < 1200 && (section || key === "s")) {
        event.preventDefault();
        chordAt = 0;
        navigate(section?.[0] ?? "settings");
      } else if (key === "g") chordAt = Date.now();
      else {
        chordAt = 0;
        if (key === "c") {
          event.preventDefault();
          if (clone !== null) copyClone(clone);
        }
      }
    };
    document.addEventListener("keydown", keydown);
    return () => {
      document.removeEventListener("keydown", keydown);
    };
  });
  const crumbs: ChromeCrumb[] = [
    {
      id: "repository",
      label: route.repo,
      siblings: (repos.data?.repos ?? (detail ? [detail.repo] : []))
        .slice(0, 16)
        .map((repo) => ({ id: repo.name, label: repo.name })),
      select: (sibling) => {
        go(
          href({
            ...route,
            repo: sibling ?? route.repo,
            tab: "code",
            path: "",
            file: null,
          }),
        );
      },
    },
  ];
  if (forkRepo !== undefined)
    crumbs.push({
      id: "fork",
      label: forkRepo,
      select: () => {
        go(href({ ...route, repo: forkRepo }));
      },
    });
  if (route.tab === "settings")
    crumbs.push({ id: "section", label: "Settings" });
  if (route.tab === "issues" && route.file !== null)
    crumbs.push({ id: "issue", label: route.file });
  const views = {
    items: sections.map(([id, label, key]) => {
      const item = { id, label, hint: `G ${key.toUpperCase()}` };
      // The active Changes pane already names each state's count beside its label.
      const count =
        id === "changes" && route.tab !== "changes"
          ? changes
          : id === "issues"
            ? issues
            : 0;
      return count > 0 ? { ...item, count } : item;
    }),
    value: route.tab,
    select: (id: string) => {
      const section = sections.find((item) => item[0] === id);
      if (section) navigate(section[0]);
    },
  };
  let parts: ChromeParts = {
    crumbs,
    primary:
      clone !== null && (route.tab === "code" || route.tab === "commits")
        ? [
            {
              id: "clone",
              label: "Clone",
              hint: "Copy clone command · C",
              run: () => {
                copyClone(clone);
              },
            },
          ]
        : [],
    menu: detail
      ? [
          {
            id: "settings",
            label: "Repository settings",
            run: () => {
              navigate("settings");
            },
          },
        ]
      : [],
  };
  if (current.page === "repo" && route.tab !== "settings")
    parts = { ...parts, views };
  useChrome("repository", parts);
}
