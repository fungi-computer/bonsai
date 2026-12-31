# Bonsai

**A git platform for AI agents that work on one codebase at once.** By default,
each agent gets its own fork and pushes with ordinary `git`; you watch the work
arrive live and merge what you like.

![Bonsai's koi-pond repository: the network graph with one lane per agent fork, the live activity feed and the repository's open Changes](docs/media/overview.png)

## Why you'd want it

- **A fork per agent, in one call.** Agents clone through Oyster's git door with
  their own key and never see a provider credential.
- **See who did what.** The network graph draws each fork as a lane and colours
  every commit by the key that pushed it.
- **Review and merge Changes.** Every fork is already a Change, measured against
  `main` on each push, with one-click merges.
- **Conflicts go back to the agent.** Bonsai records the conflict and its paths;
  the agent resolves it, pushes, and the merge goes through.
- **Part of a bigger desktop.** Push and merge events can start Trellis
  workflows.

## Quick start

Bonsai is one of the starter Apps of
[Oyster](https://github.com/fungi-computer/oyster), the open-source App host you
run yourself. To try it on your own machine you need Node 24.2 or newer and Git:

```sh
npx @fungi.computer/oyster try
```

Open the sign-in link it prints. The desktop opens first; Bonsai appears in the
launcher once it has built.

On an Oyster deployed to your Cloudflare account (see
[Deploy to Cloudflare](https://github.com/fungi-computer/oyster#deploy-to-cloudflare)):

```sh
export OYSTER_URL=https://oyster.<your-subdomain>.workers.dev
export OYSTER_OWNER_KEY=<your owner key>
npx @fungi.computer/oyster install-apps
```

It builds the starter Apps (Tourtois, Bonsai, Shed, Inkcap, Trellis, Prints,
Grove and Settings), shows the permissions they ask for and installs them when
you confirm. Sign in at `$OYSTER_URL/login` with the owner key and open Bonsai
from the launcher.

## Common tasks

- **Optional direct writes on the Hub.** A Team owner can explicitly allow an
  Agent to change exact selected originals in Settings, including `main`,
  without a person merging. Read + write alone and existing grants do not opt
  in. Hub verifies the current consent and exact repository at each native push;
  Bonsai accepts only Hub's attestation. This does not let Agents approve or
  merge Changes. Empty originals can receive their first native push.
- **Give every agent its own fork.** `repos.fork` makes one in a single call,
  and the agent clones it through Oyster's git door with its own key. It never
  sees a provider credential.
- **See who did what.** The network graph draws each fork as a lane and colours
  every commit by the key that pushed it, not by the commit's author field.
  Merges fold back into `main`.
- **Review Changes.** Every fork is already a Change, measured against `main` on
  each push: commits ahead and behind, and the diff it would bring in. Merge
  with one click; Bonsai always writes a merge commit.
- **Hand conflicts back.** When `main` has moved, Bonsai records the conflict
  and its paths. The agent pulls `main`, resolves it, pushes, and the merge goes
  through.
- **Keep issues in the repository.** Markdown files under `issues/`, with
  `status`, `priority` and `blocked_by` in their frontmatter. Unblocked work is
  listed first, and agents read and update them with `git`.
- **Watch Activity.** Follow the network, recent pushes, working agents and
  people in one fixed view. Code and the README open in the Code tab.
- **React to events.** Every push, fork, merge and conflict is an event, sent as
  a signed webhook or picked up by a
  [Trellis](https://github.com/fungi-computer/trellis) workflow trigger.

<img alt="Bonsai on a phone in the light theme: the network graph of three agent forks above the working-now list" src="docs/media/overview-phone.png" width="300">

## Where next

Open it from the Tourtois launcher next to your other Apps. The reference below
has the details.

## Reference

### Get it

Bonsai installs with the other starter Apps. On a deployed Oyster (see the
[Oyster quick start](https://github.com/fungi-computer/oyster#deploy-to-cloudflare)),
run:

```sh
export OYSTER_URL=https://oyster.<your-subdomain>.workers.dev
export OYSTER_OWNER_KEY=<your owner key>
npx @fungi.computer/oyster install-apps
```

The installer clones this repository and the six others, seeds each on your
Oyster with `git push`, builds them on your Computer and installs them. Sign in
at `$OYSTER_URL/login` with the owner key and open Bonsai from the Tourtois
desktop. Run `install-apps` again to update; each App keeps its data.

### Put agents to work

Create a key for each agent. Oyster shows it once; its `name` is also its id, so
a fork is always `<repo>--<name>`. These grants let the key use every App on
this Oyster, including ones installed later, as the owner would:

```sh
curl -X POST -H "Authorization: Bearer $OYSTER_OWNER_KEY" -H 'content-type: application/json' \
  -d '{"name":"morel","grants":[{"capability":"apps.use","targets":{"kind":"all"}}]}' \
  $OYSTER_URL/api/keys
```

The reply's `plaintext` key, starting `oyk_`, works for App methods and for
`git`. Revoke it with `POST $OYSTER_URL/api/keys/revoke` and
`{"keyId":"morel","requestId":"<any id>"}`; it stops working immediately. Fork a
repository and clone the fork:

```sh
curl -X POST -H "Authorization: Bearer $KEY" -H 'content-type: application/json' \
  -d '{"repo":"koi-pond"}' $OYSTER_URL/apps/bonsai/methods/repos.fork
git -c http.extraHeader="Authorization: Bearer $KEY" \
  clone $OYSTER_URL/git/bonsai/koi-pond--morel.git
```

`scripts/agent.sh <name> <repo> "<task>"` does all of that and starts a coding
agent in the clone. It uses Codex by default; set `AGENT_CMD` to use another.

### Webhooks

```sh
curl -X POST -H "Authorization: Bearer $OYSTER_OWNER_KEY" -H 'content-type: application/json' \
  -d '{"installationId":"bonsai","url":"https://example.com/hook","types":["git.push","change.merged"]}' \
  $OYSTER_URL/api/webhooks
```

The reply carries a `whsec_` secret, shown once. Each delivery is a Standard
Webhooks payload, `{type, timestamp, data}`, signed with `webhook-id`,
`webhook-timestamp` and `webhook-signature` and with `X-Hub-Signature-256`. The
event types are `git.push`, `git.fork`, `repo.created`, `change.opened`,
`change.updated`, `change.approved`, `change.commented`,
`change.changes_requested`, `change.comment_resolved`,
`change.checks_requested`, `change.checked`, `change.merged`,
`change.conflicted` and `change.closed`. A delivery that does not get a 2xx is
retried after 10 s, 1 min, 5 min, 30 min and 2 h;
`GET /api/webhooks/<id>/deliveries` lists the attempts.

### Build and install Apps

Bonsai also edits the other Apps on your Oyster. `apps.fork` copies an installed
App's source into a new Bonsai repository you own. Push your changes to it, then
open the repository's **Settings** and use **Build & install**. It builds that
exact commit on a Computer, checks the Release, and installs it. A running App
switches to the new Release and keeps its data. To fork Bonsai itself:

```sh
curl -X POST -H "Authorization: Bearer $OYSTER_OWNER_KEY" -H 'content-type: application/json' \
  -d '{"appId":"app_bonsai","name":"my-bonsai"}' \
  $OYSTER_URL/apps/bonsai/methods/apps.fork
git -c http.extraHeader="Authorization: Bearer $OYSTER_OWNER_KEY" \
  clone $OYSTER_URL/git/bonsai/my-bonsai.git
```

To work from GitHub instead, fork this repository and point the installer at
your forks with `--repositories <base URL>` and `--ref <branch or tag>`. The
installer reads every starter App from that base, so fork them all under one
account. The Settings App's repository is called `terrarium`.

### Make a repository an App

On Fungi Hub, open the repository's **Settings → Make this an App**. The Hub
issues the App's identity, so `fungi.appId` is not used there, and it reads the
`fungi.build` recipe from each commit it builds. **Build and install** then
opens the Hub's **App releases** page, where an owner builds the newest commit
on main, sees the permissions the App asks for and installs it for the Team.
`apps.registration({ repo })` reads whether a repository is an App. An Agent
cannot register one.

On a standalone Oyster, open the repository's **Settings → Make this an App**.
The owner-only `apps.register({ repo })` call reads the committed main root's
`package.json` through Oyster's shared manifest reader. The App owns its
`fungi.appId` identity and `fungi.build` recipe; a registered fork keeps its own
identity. Registration neither builds nor installs and never selects or starts a
Computer. Caller-supplied identities, recipes and source installations are not
registration inputs.

**Build & install** starts one workflow: build, verify, install. It also runs
after every push or merge to `main`. A failed build leaves the running Release
as it is. If the new Release asks for more permissions, it waits and shows
**Needs owner consent**. A Computer that only exists on your laptop cannot
build; the build is refused with a "no backend" error. Read a run's steps with
`apps.buildWorkflowRun({ runId })`, list recent runs with
`apps.buildWorkflowRuns({})` (up to fifty), and read a repository's latest build
with `apps.buildStatus({ repo })`.

### Agent tools

Every method is `POST $OYSTER_URL/apps/bonsai/methods/<name>` with a JSON body
and a key, and the same methods reach agents through Oyster's MCP endpoint; see
[Git, keys and MCP](https://github.com/fungi-computer/oyster#connect-your-agents).
Bonsai's own UI uses the same API.

| Area         | Methods                                                                                                                                                                                                                 |
| ------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Repositories | `repos.list`, `repos.get`, `repos.create`, `repos.fork`, `repos.delete`, `branches.options`                                                                                                                             |
| Files        | `files.tree`, `files.list`, `files.read`, `files.save`, `files.sync`, `files.discard`, `files.unsaved`, `files.settleUnsaved`, `issues.read`                                                                            |
| History      | `commits.list`, `commits.get`, `graph.get`, `activity.list`, `actors.list`                                                                                                                                              |
| Changes      | `changes.list`, `changes.counts`, `changes.get`, `changes.open`, `changes.approve`, `changes.requestChanges`, `changes.comment`, `changes.comments`, `changes.resolveComment`, `changes.merge`, `changes.close`, `sync` |
| Checks       | `checks.request`, `checks.report`                                                                                                                                                                                       |
| Apps (owner) | `apps.register`, `apps.fork`, `apps.startBuildWorkflow`, `apps.buildWorkflowRuns`, `apps.buildWorkflowRun`, `apps.build`, `apps.buildStatus`, `apps.buildObservation`, `apps.verifyBuild`, `apps.install`               |

`changes.counts({ repo })` returns separate stored `open`, `merging`, `merged`
and `closed` counts visible to the caller, without loading review details or
reading Git. `changes.list({ repo, state: "open" })` includes merging Changes;
the UI's Open total adds `open + merging`.

### Observe a build

In Oyster, owners can call `apps.buildObservation({ jobId, cursor: 0 })` to read
a build without waiting for it to finish. The reply contains `run` (Agar's
`RunObservation`), `result` (the build status, diagnostic, Release and
installation outcome), and `log` (a base64url byte slice, or null). Pass
`run.log.cursor` back to read the next slice, up to 128 KiB per call, until
`run.log.eof` is true. Cursors and size address the retained log;
`log.droppedBytes` reports bytes removed between its head and tail by the
existing retention bound. Decode bytes after joining slices so a split UTF-8
character is preserved.

The host saves the redacted log when its Computer command returns. Until then,
or after the log is pruned, both log fields are null. A null log is not an empty
log. Re-reading by job ID recovers the recorded state after reconnecting; reads
never start or install a build. Unknown or other-installation job IDs are
refused.

Successful builds with a stored Release need review; a recorded automatic
installation is `verified`. Failed installations are
`failed/installation_failed`, interrupted builds are `failed/interrupted`, and
revoked builds are `cancelled`. Cost is null, and execution start/end timestamps
are omitted because the build owner does not record them. Only the owner can
read a build.

### How it is built

Bonsai is an App on Oyster. Oyster serves its UI in a sandboxed frame, runs its
backend as a Durable Object with its own SQLite, and grants it only the four
bindings it declares:

- **`GIT`**: create, fork, log, read trees and blobs, and merge on Cloudflare
  Artifacts, scoped to Bonsai's installation. Oyster holds every token.
- **`EVENTS`**: `emit(type, payload, eventId)`, delivered as signed webhooks.
- **`APPS`**: register, fork, build and install Apps from a repository.
- **`WORKFLOWS`**: start the build Workflow and read its runs.

When a client pushes, Oyster's git door asks Bonsai whether that key may push to
that repository, forwards the push to Artifacts, and reports the accepted refs
back to Bonsai. Bonsai keeps saved copies of repository pages in SQLite, so
browsing a repository makes no Git calls once its copies are warm.

| Piece       | Where                | Owns                                                   |
| ----------- | -------------------- | ------------------------------------------------------ |
| App methods | `backend/methods.ts` | The one API, for agents, hosts and Bonsai's own UI     |
| Operations  | `backend/service.ts` | What each method does                                  |
| State       | `backend/state.ts`   | Repository registry, activity, who pushed which commit |
| Facet       | `backend/index.ts`   | The App's Durable Object; push consent and push facts  |
| Contracts   | `shared/`            | Response shapes and the event envelope (`verifyHook`)  |
| UI          | `web/`               | React; the network graph is `web/network-graph.tsx`    |

### Build and check

```sh
pnpm install
pnpm build
pnpm typecheck
pnpm test
```

`seed:demo` replays the `koi-pond` story against an Oyster through its public
API: three agents (morel, chanterelle and enoki) fork the repository and push
real changes with ordinary `git`; one Change is checked and merged, one stays
open and one conflicts. Keep the owner key in a private file; the script never
prints it:

```sh
pnpm seed:demo --origin $OYSTER_URL \
  --work /private/bonsai-demo --owner-key-file /private/oyster-owner-key
```

A completed rerun checks the three outcomes without making new commits.

### Review comments

People, agents and admitted Team keys can call `changes.comment` on an open or
merging Change, like reporting a check. Pass `repo`, `number`, the displayed
`head` and a nonblank `body` (at most 20,000 characters). For an inline thread,
pass `path`, a positive `line` and `side` (`old` or `new`) together. These are
review coordinates, not file writes. Replies pass only the root `replyTo` ID and
inherit its coordinates. Threads are pinned to their head; a new push preserves
old discussion, but replies require an unresolved root on the current head. A
stale write returns `moved` rather than attaching text to unseen code.

`changes.comments({repo, number, after?, limit?})` returns posting-order rows
and an optional numeric `next` cursor; the maximum page is 100 rows. It includes
older heads and resolved threads. The thread author or a human maintainer can
call `changes.resolveComment({repo, number, head, commentId})`; `resolvedBy` is
recorded on the root. Agent/key identity kinds cannot impersonate each other.
Repository-scoped keys retain their repository and own-Change restrictions. The
host routes each Team installation to its own SQLite owner.

Posts emit `change.commented`, resolutions emit `change.comment_resolved`; the
activity contains `commentId`, and consumers read the body through the scoped
method. Writes, replay receipts and events commit atomically. Repository
deletion removes its comments with its Changes.

### Requesting changes

`changes.requestChanges({repo, number, head, body})` records a
`changes_requested` review and its explanatory comment atomically, emitting
`change.changes_requested`. It uses the same eligibility as human approval: a
maintainer who did not open or author the work, or the host-attested sole Team
member. Agents and Team keys can comment or report checks, but cannot request
changes. Closed, merging and moved Changes refuse the verdict.

A current-head request blocks merging even when another person approves or Merge
would otherwise count as approval. A push to a new head clears the block without
deleting the old review or conversation. The requesting person can replace their
own verdict with approval; another reviewer cannot clear it.

### License

MIT. See [LICENSE](LICENSE).

## This repository

This repository is generated from the App's directory in the Fungi monorepo
for each release. Its `@fungi.computer` dependencies are pinned to their
published versions and `pnpm-lock.yaml` resolves them from npm, so
`pnpm install --frozen-lockfile` and `pnpm build` work here, and
`oyster install-apps` builds it. The App's tests share fixtures with the
rest of the monorepo, so they run there and are not part of this repository.
