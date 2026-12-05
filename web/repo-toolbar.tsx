import { useEffect, useId, useRef, useState } from "react";
import { Button } from "@fungi.computer/caps/components/button";
import { CopyField } from "@fungi.computer/caps/components/copy-field";
import {
  Popover,
  PopoverAnchor,
} from "@fungi.computer/caps/components/popover";
import { Select } from "@fungi.computer/caps/components/select";
import type { RepoDetail } from "../shared/contract.js";
import { href, useRouter, type Route } from "./router.js";
import { gitCommands } from "./git-commands.js";

/** Branch and clone controls belong with the Code and History they affect. */
export function RepoToolbar({
  detail,
  route,
}: {
  detail: RepoDetail;
  route: Extract<Route, { page: "repo" }>;
}) {
  const { go } = useRouter();
  const allLanes = route.tab === "commits" && detail.repo.parent === null;
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLDivElement>(null);
  const trigger = useRef<HTMLButtonElement>(null);
  const popoverId = useId();
  useEffect(() => {
    if (!open) return;
    const dismiss = (event: PointerEvent) => {
      if (
        event.target instanceof Node &&
        !anchor.current?.contains(event.target)
      )
        setOpen(false);
    };
    const escape = (event: KeyboardEvent) => {
      if (event.key === "Escape") {
        setOpen(false);
        trigger.current?.focus();
      }
    };
    document.addEventListener("pointerdown", dismiss);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", dismiss);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);
  return (
    <div
      className="bonsai-repo-toolbar"
      role="toolbar"
      aria-label="Repository tools"
    >
      <Select
        aria-label="Branch"
        value={route.ref ?? (allLanes ? "" : detail.defaultBranch)}
        onChange={(event) => {
          go(
            href({
              ...route,
              ref: event.target.value === "" ? null : event.target.value,
              path: "",
              file: null,
            }),
            { replace: true },
          );
        }}
      >
        {allLanes ? <option value="">All lanes</option> : null}
        {detail.refs
          .filter((ref) => ref.name.startsWith("refs/heads/"))
          .map((ref) => (
            <option key={ref.name} value={ref.name.slice(11)}>
              {ref.name.slice(11)}
            </option>
          ))}
      </Select>
      <PopoverAnchor ref={anchor}>
        <Button
          variant="outline"
          size="sm"
          ref={trigger}
          aria-controls={popoverId}
          aria-expanded={open}
          onClick={() => {
            setOpen(!open);
          }}
        >
          Clone
        </Button>
        <Popover
          id={popoverId}
          className="z-20 w-72 max-w-[calc(100vw-2rem)]"
          open={open}
          side="bottom"
          role="region"
          aria-label="Clone repository"
        >
          <CopyField
            value={gitCommands(detail.cloneUrl, detail.defaultBranch).clone}
            displayValue={detail.cloneUrl}
            fieldLabel="Clone repository"
          />
        </Popover>
      </PopoverAnchor>
    </div>
  );
}
