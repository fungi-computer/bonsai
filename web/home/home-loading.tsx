import { Skeleton } from "@fungi.computer/caps/components/skeleton";

/**
 * The home until its lists are in: a summary line and rows as tall as theirs.
 * Repositories and Changes are read one after the other; both waits draw this
 * one outline, so nothing on screen changes between them.
 */
export function HomeLoading({ label }: { label: string }) {
  return (
    <div role="status" className="bonsai-home-loading">
      <span className="sr-only">{label}</span>
      <Skeleton className="bonsai-home-loading-summary" />
      {[0, 1, 2, 3].map((row) => (
        <div key={row} aria-hidden="true">
          <Skeleton />
        </div>
      ))}
    </div>
  );
}
