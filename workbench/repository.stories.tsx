import { Empty, olderHash, Repository } from "./repository-frame.js";

export default { title: "Bonsai" };

export const History = () => <Repository />;

/** A link names a commit older than the pages read so far. */
export const HistoryOlderCommit = () => <Repository commit={olderHash} />;

/** Nobody pushed in the last 15 minutes: no empty Working now heading. */
export const ActivityQuiet = () => <Repository tab="activity" />;

/** On the Hub an empty repository offers no command that cannot work there. */
export function EmptyOnTheHub() {
  return <Empty cloneUrl="https://fungi.example/teams/t/apps/b/git/pond.git" />;
}

/** On an Oyster the commands work as pasted. */
export function EmptyOnOyster() {
  return <Empty cloneUrl="http://127.0.0.1:29800/git/bonsai/pond.git" />;
}
