import { useRepositoryFooter } from "./repo-toolbar.js";
import { HomePage } from "./home/home-page.js";
import { ChangePage } from "./change/change-page.js";
import { useAppContext, useWindowStatus } from "@fungi.computer/agar/react";
import { mountApp } from "@fungi.computer/agar-browser/react";
import type { AppRoot } from "@fungi.computer/agar";
import { QueryClient } from "@tanstack/react-query";
import { StrictMode } from "react";
import { OpenFromTeam } from "@fungi.computer/caps/blocks/open-from-team";
import { Sigil } from "@fungi.computer/sigils";
import { Toaster } from "@fungi.computer/caps/components/toaster";
import "@fungi.computer/caps/fonts.css";
import "./bonsai.css";
import { productName } from "../shared/contract.js";
import { useLive } from "./api.js";
import { pageShell, RepoPage } from "./pages.js";
import { CommitPage } from "./commit-page.js";
import { HostGitAccess } from "./host-access.js";
import { connect } from "./transport.js";
import { RouterProvider, useRouter } from "./router.js";

function Shell({ app }: { app: AppRoot | null }) {
  const { route } = useRouter();
  const live = useLive();
  const permissions = useAppContext(app)?.permissions;
  const footer = useRepositoryFooter(live);
  useWindowStatus(app, footer.items, footer.activate);
  return (
    <HostGitAccess permissions={permissions}>
      <div className={pageShell(route)}>
        <Toaster />
        {footer.dialog}
        <main className="bonsai-page">
          {route.page === "home" ? (
            <HomePage />
          ) : route.page === "repo" ? (
            <RepoPage key={route.repo} route={route} live={live} />
          ) : route.page === "change" ? (
            <ChangePage
              key={`${route.repo}:${String(route.number)}`}
              repo={route.repo}
              number={route.number}
            />
          ) : (
            <CommitPage repo={route.repo} hash={route.hash} />
          )}
        </main>
      </div>
    </HostGitAccess>
  );
}

const client = new QueryClient({
  defaultOptions: {
    queries: { staleTime: 10_000, refetchOnWindowFocus: false, retry: 1 },
  },
});

const root = document.getElementById("bonsai-root");
if (!root) throw new Error("Bonsai's root element is missing");
mountApp(
  root,
  { name: productName, queryClient: client },
  ({ app, status }) => {
    if (status === "connecting") return null;
    if (status === "standalone")
      return (
        <OpenFromTeam
          icon={<Sigil name="bonsai" />}
          title="Bonsai can't show repositories here"
        />
      );
    connect(app);
    return (
      <StrictMode>
        <RouterProvider navigation={app?.window.navigation}>
          <Shell app={app} />
        </RouterProvider>
      </StrictMode>
    );
  },
);
