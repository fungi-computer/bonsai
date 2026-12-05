import { useEffect } from "react";
import { useChrome, type ChromeCrumb } from "@fungi.computer/agar/react";
import {
  Tabs,
  TabsList,
  TabsTrigger,
} from "@fungi.computer/caps/components/tabs";
import { inspectIssueTree } from "@fungi.computer/issues";
import { gitCommands } from "./git-commands.js";
import type { RepoDetail } from "../shared/contract.js";
import { useIssueFiles, useRepos } from "./api.js";
import { reportCaughtError } from "./parts.js";
import { href, useRouter, type Route } from "./router.js";

function copyClone(detail: RepoDetail) {
  navigator.clipboard
    .writeText(gitCommands(detail.cloneUrl, detail.defaultBranch).clone)
    .catch(reportCaughtError);
}

const sections = [
  ["overview", "Overview", "o"],
  ["code", "Code", "c"],
  ["commits", "History", "h"],
  ["changes", "Changes", "x"],
  ["issues", "Issues", "i"],
] as const;

function IssueCount({ repo, refName }: { repo: string; refName: string }) {
  const files = useIssueFiles(repo, refName);
  const count = files.data
    ? inspectIssueTree(files.data.files).frontier.length
    : 0;
  return count > 0 ? <span className="bonsai-tab-count">{count}</span> : null;
}

export function RepoNavigation({
  detail,
  route,
  changes,
  controlsTarget,
}: {
  detail: RepoDetail | undefined;
  route: Extract<Route, { page: "repo" }>;
  changes: number;
  controlsTarget?: (element: HTMLDivElement | null) => void;
}) {
  const { go } = useRouter();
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
          if (detail) copyClone(detail);
        }
      }
    };
    document.addEventListener("keydown", keydown);
    return () => {
      document.removeEventListener("keydown", keydown);
    };
  });
  return (
    <div className="bonsai-tab-shell">
      <Tabs
        className="bonsai-repo-tabs-root"
        value={route.tab}
        onValueChange={(value) => {
          const section = sections.find((item) => item[0] === value);
          if (section) navigate(section[0]);
        }}
      >
        <TabsList aria-label="Repository sections" className="bonsai-repo-tabs">
          {sections.map(([tab, label, key]) => (
            <TabsTrigger key={tab} value={tab} title={`G ${key.toUpperCase()}`}>
              {label}
              {tab === "changes" && changes > 0 ? (
                <span className="bonsai-tab-count">{changes}</span>
              ) : null}
              {tab === "issues" && detail ? (
                <IssueCount
                  repo={route.repo}
                  refName={route.ref ?? detail.defaultBranch}
                />
              ) : null}
            </TabsTrigger>
          ))}
        </TabsList>
      </Tabs>
      <div
        className="bonsai-tab-controls"
        ref={controlsTarget}
        hidden={route.tab !== "overview"}
      />
    </div>
  );
}

/** Register the repository path before a page adds its Change or issue crumb. */
export function useRepositoryChrome(
  route: Extract<Route, { page: "repo" }>,
  detail: RepoDetail | undefined,
  forkRepo?: string,
) {
  const { go } = useRouter();
  const repos = useRepos();
  const navigate = (tab: Extract<Route, { page: "repo" }>["tab"]) => {
    go(href({ ...route, tab, file: null, path: "" }));
  };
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
            tab: "overview",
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
  crumbs.push({
    id: "section",
    label:
      sections.find((section) => section[0] === route.tab)?.[1] ?? "Settings",
    select: () => {
      navigate(route.tab);
    },
  });
  if (route.tab === "issues" && route.file !== null)
    crumbs.push({ id: "issue", label: route.file });
  useChrome("repository", {
    crumbs,
    menu: detail
      ? [
          {
            id: "clone",
            label: "Copy clone command",
            run: () => {
              copyClone(detail);
            },
          },
          {
            id: "settings",
            label: "Repository settings",
            run: () => {
              navigate("settings");
            },
          },
        ]
      : [],
  });
}
