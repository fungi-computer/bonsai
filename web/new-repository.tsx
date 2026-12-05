import { useRef, useState } from "react";
import { useQueryClient } from "@tanstack/react-query";
import { reportCaughtError } from "./parts.js";
import { Button } from "@fungi.computer/caps/components/button";
import { Checkbox } from "@fungi.computer/caps/components/checkbox";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@fungi.computer/caps/components/dialog";
import { Field } from "@fungi.computer/caps/components/field";
import { Input } from "@fungi.computer/caps/components/input";
import { SetupNotice } from "@fungi.computer/caps/blocks/setup-notice";
import { repoNameProblem } from "../shared/repo-name.js";
import { createRepository } from "./api.js";
import { useRouter } from "./router.js";
import { isPermissionDenied, requestGitAccess } from "./transport.js";

/** Name a repository, optionally commit a README, and open it. */
export function NewRepositoryDialog({
  open,
  onOpenChange,
}: {
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const client = useQueryClient();
  const { go } = useRouter();
  const [name, setName] = useState("");
  const [readme, setReadme] = useState(true);
  const inFlight = useRef(false);
  const [creating, setCreating] = useState(false);
  const [needsAccess, setNeedsAccess] = useState(false);
  const [waiting, setWaiting] = useState(false);
  const problem = repoNameProblem(name);

  async function create(): Promise<"created" | "refused" | "failed"> {
    if (inFlight.current) return "refused";
    if (problem !== null) {
      reportCaughtError(new Error(problem));
      return "refused";
    }
    inFlight.current = true;
    setCreating(true);
    try {
      const created = await createRepository({ name, readme });
      await client.invalidateQueries({ queryKey: ["repos"] });
      onOpenChange(false);
      setName("");
      setNeedsAccess(false);
      go(`/${encodeURIComponent(created.name)}`);
      return "created";
    } catch (error) {
      if (error instanceof Error && isPermissionDenied(error))
        setNeedsAccess(true);
      if (error instanceof Error) reportCaughtError(error);
      else
        reportCaughtError(
          new Error("Internal error, ref bonsai-create-repository", {
            cause: error,
          }),
        );
      return "failed";
    } finally {
      inFlight.current = false;
      setCreating(false);
    }
  }

  async function approve(): Promise<void> {
    setWaiting(true);
    try {
      const outcome = await requestGitAccess();
      if (outcome === "granted") {
        setNeedsAccess(false);
        await create();
      } else if (outcome === "declined") {
        reportCaughtError(
          new Error("Bonsai needs Git access to create a repository."),
        );
      } else if (outcome === "unavailable") {
        reportCaughtError(
          new Error(
            "Open this Oyster's App settings and allow Git for Bonsai.",
          ),
        );
      }
    } catch (error) {
      if (error instanceof Error) reportCaughtError(error);
      else
        reportCaughtError(
          new Error("Internal error, ref bonsai-git-access", { cause: error }),
        );
    } finally {
      setWaiting(false);
    }
  }

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="bonsai-new-repository">
        <DialogHeader className="mb-4">
          <DialogTitle>New repository</DialogTitle>
          <DialogDescription>
            Pick a short name. Lowercase letters, digits and dashes work.
          </DialogDescription>
        </DialogHeader>
        <form
          noValidate
          className="space-y-4"
          onSubmit={(event) => {
            event.preventDefault();
            void create();
          }}
        >
          <Field label="Name" required>
            <Input
              disabled={creating || waiting}
              autoFocus
              value={name}
              placeholder="koi-pond"
              onChange={(event) => {
                setName(event.target.value);
              }}
            />
          </Field>
          <Field label="Start with a README" orientation="inline">
            <Checkbox
              checked={readme}
              onChange={(event) => {
                setReadme(event.target.checked);
              }}
            />
          </Field>
          {needsAccess ? (
            <SetupNotice
              variant="inline"
              need="Bonsai needs Git access to save your repositories"
              cause="Approve once and Bonsai can save your repositories."
              fix={{
                label: "Approve",
                onSelect: () => void approve(),
                pending: waiting,
              }}
              waitingFor="your answer"
            />
          ) : null}
          <DialogFooter className="mt-2">
            <Button
              type="button"
              variant="ghost"
              disabled={creating}
              onClick={() => {
                onOpenChange(false);
              }}
            >
              Cancel
            </Button>
            <Button type="submit" disabled={creating || needsAccess}>
              {creating ? "Creating…" : "Create repository"}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
