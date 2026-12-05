import type { Change } from "../shared/contract.js";

/** Caller-specific statuses already contain the backend's review decision. */
export type ReviewQueue = {
  needsYou: Change[];
  checksRunning: Change[];
  waitingOnAgent: Change[];
  merging: Change[];
  done: Change[];
};
const sectionFor = {
  ready: "needsYou",
  "needs-approval": "needsYou",
  "checks-running": "checksRunning",
  conflict: "waitingOnAgent",
  "changes-requested": "waitingOnAgent",
  "checks-failed": "waitingOnAgent",
  merging: "merging",
  merged: "done",
  closed: "done",
} as const satisfies Record<Change["status"], keyof ReviewQueue>;

/** Group a queue without changing the caller's rows or inventing client policy. */
export function groupChanges(changes: readonly Change[]): ReviewQueue {
  const groups: ReviewQueue = {
    needsYou: [],
    checksRunning: [],
    waitingOnAgent: [],
    merging: [],
    done: [],
  };
  for (const change of changes) groups[sectionFor[change.status]].push(change);
  for (const section of Object.values(groups))
    section.sort((left, right) => right.updatedAt - left.updatedAt);
  return groups;
}

/** A count of the loaded queue, including merges still in progress. */
export function queueSummary(changes: readonly Change[]): string {
  const groups = groupChanges(changes);
  const open = changes.length - groups.done.length;
  const summary = `${String(open)} open · ${String(groups.needsYou.length)} needs you · ${String(groups.waitingOnAgent.length)} waiting on an agent · ${String(groups.checksRunning.length)} ${groups.checksRunning.length === 1 ? "check" : "checks"} running`;
  return groups.merging.length === 0
    ? summary
    : `${summary} · ${String(groups.merging.length)} merging`;
}
