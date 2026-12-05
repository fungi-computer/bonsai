import { DataList, DataRow } from "@fungi.computer/caps/components/data-list";
import type { RepoSummary } from "../../shared/contract.js";
import { Sparkline } from "../parts.js";
import { relativeTime } from "../../shared/presentation.js";
import { Link } from "../router.js";

export function Repositories({ repos }: { repos: readonly RepoSummary[] }) {
  const openChanges = repos.reduce(
    (count, repo) => count + repo.openChanges,
    0,
  );
  return (
    <section aria-label="Repositories" className="bonsai-home-frame">
      <h1>Repositories</h1>
      <p className="bonsai-home-summary">
        {repos.length} {repos.length === 1 ? "repository" : "repositories"} ·{" "}
        {openChanges} open {openChanges === 1 ? "change" : "changes"}
      </p>
      <div className="bonsai-repository-head" aria-hidden="true">
        <span>Name</span>
        <span className="bonsai-repository-description">Description</span>
        <span className="bonsai-repository-forks">Forks</span>
        <span>Changes</span>
        <span>Last push</span>
        <span className="bonsai-repository-activity">Last 24 hours</span>
      </div>
      <DataList density="compact" aria-label="Repository list">
        {repos.map((repo) => (
          <DataRow key={repo.name} className="bonsai-repository-row">
            <Link to={`/${encodeURIComponent(repo.name)}`}>{repo.name}</Link>
            <span
              className="bonsai-repository-description"
              title={repo.description ?? undefined}
            >
              {repo.description}
            </span>
            <span className="bonsai-repository-forks">
              {repo.forks.length} {repo.forks.length === 1 ? "fork" : "forks"}
            </span>
            <span>{repo.openChanges} open</span>
            <time>
              {repo.lastPushAt === null
                ? "No pushes"
                : relativeTime(repo.lastPushAt)}
            </time>
            <span className="bonsai-repository-activity">
              <Sparkline values={repo.activity} width={90} height={24} />
            </span>
          </DataRow>
        ))}
      </DataList>
    </section>
  );
}
