import { useEffect, useState } from "react";
import {
  statusText,
  type AppStatusAction,
  type AppStatusItem,
} from "@fungi.computer/agar";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
} from "@fungi.computer/caps/components/dialog";
import { Select } from "@fungi.computer/caps/components/select";
import { useRepo, type LiveState } from "./api.js";
import { href, useRouter } from "./router.js";

/** The attachment and live readout share the App's one host-drawn footer. */
export function useRepositoryFooter(live: LiveState) {
  const { route, go } = useRouter();
  const [open, setOpen] = useState(false);
  const selecting =
    route.page === "repo" && (route.tab === "code" || route.tab === "commits");
  useEffect(() => {
    if (!selecting) setOpen(false);
  }, [selecting]);
  const detail = useRepo(selecting ? route.repo : null);
  const allLanes =
    selecting && route.tab === "commits" && detail.data?.repo.parent === null;
  const branch = selecting
    ? (route.ref ?? (allLanes ? "" : (detail.data?.defaultBranch ?? "main")))
    : "";
  const items: AppStatusItem[] = [];
  if (selecting && detail.data)
    items.push({
      id: "branch",
      kind: "button",
      text: statusText(branch || "All branches"),
      title: "Choose branch",
      opens: "dialog",
      expanded: open,
    });
  if (live.error !== null || !live.connected)
    items.push({
      kind: "text",
      id: "live",
      text: live.error ?? "Connecting",
      tone: live.error !== null ? "error" : "neutral",
    });
  const activate = ({ itemId }: AppStatusAction) => {
    if (itemId !== "branch" || !selecting || !detail.data) return false;
    setOpen(true);
    return true;
  };
  return {
    items,
    activate,
    dialog:
      selecting && detail.data ? (
        <Dialog open={open} onOpenChange={setOpen}>
          <DialogContent keepMounted={false}>
            <DialogHeader>
              <DialogTitle>Choose branch</DialogTitle>
            </DialogHeader>
            <Select
              aria-label="Branch"
              value={branch}
              onChange={(event) => {
                go(
                  href({
                    ...route,
                    ref: event.target.value || null,
                    path: "",
                    file: null,
                  }),
                  { replace: true },
                );
                setOpen(false);
              }}
            >
              {allLanes ? <option value="">All branches</option> : null}
              {detail.data.refs
                .filter((ref) => ref.name.startsWith("refs/heads/"))
                .map((ref) => (
                  <option key={ref.name} value={ref.name.slice(11)}>
                    {ref.name.slice(11)}
                  </option>
                ))}
            </Select>
          </DialogContent>
        </Dialog>
      ) : null,
  };
}
