import { relativeTime } from "../shared/presentation.js";
import { useEffect, useState } from "react";
import { Button } from "@fungi.computer/caps/components/button";
import { Disclosure } from "@fungi.computer/caps/components/disclosure";
import {
  fileSyncResult,
  type FileContent,
} from "@fungi.computer/agar/roles/files";
import { editInFilesEditor, callMethod } from "./transport.js";
import type { RepoDetail } from "../shared/contract.js";
import { useFiles, useFile, useFilesEditor } from "./api.js";
import { DataList, DataRow } from "@fungi.computer/caps/components/data-list";
import { File, Folder } from "lucide-react";
import "./code-tab.css";
import { actorLabel, firstLine, formatBytes, shortHash } from "./format.js";
import {
  Loading,
  Failure,
  reportCaughtError,
  useReadFailure,
  type AgentColors,
} from "./parts.js";
import { QuickSetup } from "./quick-setup.js";
import { UnsavedFiles } from "./unsaved-files.js";
import { href, Link, useRouter, type Route } from "./router.js";
import { FileView, Markdown, RepoTree } from "./views.js";

type PendingFileEdit = NonNullable<FileContent["pending"]>;
// Cached pending edits retain their identity across visits; weak entries expire with the cache.
const notifiedSyncEdits = new WeakSet<PendingFileEdit>();

const syncFailureCauses = {
  branch_missing: "The branch no longer exists",
  access_changed: "Your access to this repository has changed",
  permanent_material: "The Git data needed to sync this edit is unavailable",
  sync_failed: "Git did not confirm that the edit reached the branch",
} satisfies Record<NonNullable<PendingFileEdit["failure"]>, string>;

export function CodeTab({
  route,
  detail,
  colors,
}: {
  route: Extract<Route, { page: "repo" }>;
  detail: RepoDetail;
  colors: AgentColors;
}) {
  const { go } = useRouter();
  const [wide, setWide] = useState(
    () => matchMedia("(min-width: 1024px)").matches,
  );
  const [treeOpen, setTreeOpen] = useState(false);
  const [rawPath, setRawPath] = useState<string | null>(null);
  const [syncing, setSyncing] = useState(false);
  const editor = useFilesEditor();
  const editLabel =
    editor.data === undefined || editor.data === null
      ? null
      : editor.data.displayName === null
        ? "Edit"
        : `Edit in ${editor.data.displayName}`;
  useEffect(() => {
    const media = matchMedia("(min-width: 1024px)");
    const update = () => {
      setWide(media.matches);
    };
    update();
    media.addEventListener("change", update);
    return () => {
      media.removeEventListener("change", update);
    };
  }, []);
  const ref = route.ref ?? detail.defaultBranch;
  const files = useFiles(route.repo, ref, !detail.empty);
  const readme =
    files.data?.paths.find((path) => /^readme(\.md)?$/iu.test(path)) ?? null;
  const shown = route.file ?? (route.path === "" ? readme : null);
  const raw = route.file !== null && rawPath === shown;
  const file = useFile(route.repo, ref, shown);
  const shownText = file.data?.pending?.text ?? file.data?.text ?? null;
  const pending = file.data?.pending;
  // Bonsai never retries these; only saving the text again sends it.
  const needsNewSave =
    pending?.failure === "access_changed" ||
    pending?.failure === "permanent_material";
  const syncCause =
    pending?.state === "failed"
      ? syncFailureCauses[pending.failure ?? "sync_failed"]
      : pending?.state === "conflict"
        ? "The file changed on the branch; compare it with your text"
        : null;
  const syncMessage =
    syncCause === null || shown === null
      ? null
      : `${shown}: ${syncCause}. Your text is kept.`;
  useEffect(() => {
    if (syncMessage !== null && pending && !notifiedSyncEdits.has(pending)) {
      notifiedSyncEdits.add(pending);
      reportCaughtError(new Error(syncMessage));
    }
  }, [syncMessage, pending]);
  useReadFailure(
    "Files",
    files.data === undefined ? null : files.error,
    files.refetch,
  );
  useReadFailure(
    "File",
    file.data === undefined ? null : file.error,
    file.refetch,
  );
  if (detail.empty) return <QuickSetup detail={detail} />;
  const tree = files.isPending ? (
    <Loading label="Loading files" />
  ) : files.isError && files.data === undefined ? (
    <Failure
      what="Files"
      error={files.error}
      retry={() => {
        void files.refetch();
      }}
    />
  ) : (
    <div
      className="flex"
      style={{
        height: Math.min(480, Math.max(90, files.data.paths.length * 30 + 60)),
      }}
    >
      <RepoTree
        key={`${route.repo}:${files.data.commit.hash}`}
        paths={files.data.paths}
        active={shown}
        onOpen={(path) => {
          setTreeOpen(false);
          setRawPath(null);
          go(href({ ...route, path: "", file: path }));
        }}
      />
    </div>
  );
  const directory = route.path === "" ? "" : `${route.path}/`;
  const entries = new Map<string, boolean>();
  for (const path of files.data?.paths ?? []) {
    if (!path.startsWith(directory)) continue;
    const relative = path.slice(directory.length);
    const [name] = relative.split("/");
    if (name) entries.set(name, relative.includes("/"));
  }
  const fileCount = [...entries.values()].filter((folder) => !folder).length;
  return (
    <div
      className={
        route.file === null ? "bonsai-code" : "bonsai-code bonsai-code-file"
      }
    >
      <UnsavedFiles repo={route.repo} branch={ref} />
      {route.file === null && detail.repo.description ? (
        <p className="bonsai-code-description">{detail.repo.description}</p>
      ) : null}
      {route.file === null ? (
        <section
          className="bonsai-code-directory"
          aria-label="Repository files"
        >
          {files.data ? (
            <p className="text-sm text-[var(--stipe-fg-muted)]">
              Latest commit ·{" "}
              {actorLabel(
                files.data.commit.author.name,
                colors.get(files.data.commit.author.name)?.you,
              )}{" "}
              ·{" "}
              <Link
                to={href({
                  page: "commit",
                  repo: route.repo,
                  hash: files.data.commit.hash,
                })}
              >
                {shortHash(files.data.commit.hash)}
              </Link>{" "}
              · {firstLine(files.data.commit.message)} ·{" "}
              {relativeTime(files.data.commit.committedAt * 1000)}
            </p>
          ) : null}

          <nav aria-label="File breadcrumbs" className="bonsai-code-path">
            <Link to={href({ ...route, path: "", file: null })}>
              {route.repo}
            </Link>
            {route.path ? <span> / {route.path}</span> : null}
            {files.data ? (
              <span className="shrink-0 whitespace-nowrap text-(--stipe-fg-muted)">
                {fileCount} {fileCount === 1 ? "file" : "files"}
              </span>
            ) : null}
          </nav>
          {files.isPending ? (
            <Loading label="Loading files" />
          ) : files.isError && files.data === undefined ? (
            <Failure
              what="Files"
              error={files.error}
              retry={() => {
                void files.refetch();
              }}
            />
          ) : (
            <DataList density="compact" className="bonsai-code-list">
              {route.path !== "" ? (
                <DataRow>
                  <Link
                    to={href({
                      ...route,
                      path: route.path.split("/").slice(0, -1).join("/"),
                    })}
                  >
                    ..
                  </Link>
                </DataRow>
              ) : null}
              {[...entries]
                .sort(
                  ([a, ad], [b, bd]) =>
                    Number(bd) - Number(ad) || a.localeCompare(b),
                )
                .map(([name, folder]) => (
                  <DataRow key={name}>
                    <Link
                      to={href({
                        ...route,
                        path: folder ? `${directory}${name}` : route.path,
                        file: folder ? null : `${directory}${name}`,
                      })}
                    >
                      {folder ? (
                        <Folder size={14} aria-hidden="true" />
                      ) : (
                        <File size={14} aria-hidden="true" />
                      )}
                      <span>{name}</span>
                    </Link>
                  </DataRow>
                ))}
            </DataList>
          )}
        </section>
      ) : (
        <aside className="bonsai-code-tree" aria-label="Files">
          {wide ? (
            tree
          ) : (
            <Disclosure
              open={treeOpen}
              onOpenChange={setTreeOpen}
              summary="Files"
            >
              {tree}
            </Disclosure>
          )}
        </aside>
      )}
      {shown === null ? null : (
        <section
          className="bonsai-code-content"
          aria-label={route.file === null ? "README" : "File content"}
        >
          {route.file === null ? (
            <h2 className="bonsai-code-path">{shown}</h2>
          ) : (
            <nav aria-label="File breadcrumbs" className="bonsai-code-path">
              <Link to={href({ ...route, file: null, path: "" })}>
                {route.repo}
              </Link>
              {shown.split("/").map((part, index, parts) => (
                <span key={parts.slice(0, index + 1).join("/")}>
                  {" "}
                  /{" "}
                  {index === parts.length - 1 ? (
                    part
                  ) : (
                    <Link
                      to={href({
                        ...route,
                        file: null,
                        path: parts.slice(0, index + 1).join("/"),
                      })}
                    >
                      {part}
                    </Link>
                  )}
                </span>
              ))}
            </nav>
          )}
          <div className="space-y-3">
            {route.file !== null ? (
              <div className="flex flex-wrap items-center justify-between gap-2">
                <Button
                  variant="outline"
                  size="sm"
                  onClick={() => {
                    void navigator.clipboard
                      .writeText(shown)
                      .catch(reportCaughtError);
                  }}
                >
                  Copy path
                </Button>
                <div className="flex flex-wrap items-center gap-2">
                  {file.data?.binary === false &&
                  file.data.text !== null &&
                  editLabel !== null ? (
                    <Button
                      variant="outline"
                      size="sm"
                      onClick={() => {
                        void editInFilesEditor(route.repo, ref, shown).catch(
                          reportCaughtError,
                        );
                      }}
                    >
                      {editLabel}
                    </Button>
                  ) : null}
                  {file.data?.text !== null && file.data?.text !== undefined ? (
                    <Button
                      variant="outline"
                      size="sm"
                      aria-pressed={raw}
                      onClick={() => {
                        setRawPath(raw ? null : shown);
                      }}
                    >
                      Raw
                    </Button>
                  ) : null}
                </div>
              </div>
            ) : null}
            {file.data?.pending === undefined ? null : (
              <div className="flex flex-wrap items-center gap-2 text-sm">
                <span>
                  {file.data.pending.state === "conflict"
                    ? editLabel === null
                      ? "Not saved to the project · your text is kept"
                      : `Not saved to the project · your text is kept · ${editLabel} to compare`
                    : file.data.pending.state === "failed"
                      ? needsNewSave && editLabel !== null
                        ? `Not saved to the project · your text is kept · ${editLabel} to save it again`
                        : "Not saved to the project · your text is kept"
                      : "Saving to the project…"}
                </span>
                {file.data.pending.state === "pending" ||
                (file.data.pending.state === "failed" && !needsNewSave) ? (
                  <Button
                    variant="outline"
                    size="sm"
                    onClick={() => {
                      setSyncing(true);
                      void callMethod("files.sync", {}, fileSyncResult)
                        .then(async () => {
                          await files.refetch();
                          await file.refetch();
                        })
                        .catch(reportCaughtError)
                        .finally(() => {
                          setSyncing(false);
                        });
                    }}
                    loading={syncing}
                    loadingLabel="Syncing…"
                  >
                    Sync
                  </Button>
                ) : null}
              </div>
            )}
            {route.file !== null && file.data ? (
              <p className="text-xs text-[var(--stipe-fg-muted)]">
                {formatBytes(file.data.size)}
                {shownText === null
                  ? ""
                  : ` · ${String(shownText.trimEnd().split("\n").length)} lines`}
              </p>
            ) : null}
            {file.isPending ? (
              <Loading label="Loading file" />
            ) : file.isError && file.data === undefined ? (
              <Failure
                what="File"
                error={file.error}
                retry={() => {
                  void file.refetch();
                }}
              />
            ) : shownText === null ? (
              <p>{file.data.binary ? "Binary file" : "Too large to show"}</p>
            ) : raw ? (
              <pre className="overflow-x-auto whitespace-pre text-sm">
                {shownText}
              </pre>
            ) : /\.(md|mdx|markdown)$/iu.test(shown) ? (
              <Markdown text={shownText} />
            ) : (
              <FileView path={shown} text={shownText} />
            )}
          </div>
        </section>
      )}
    </div>
  );
}
