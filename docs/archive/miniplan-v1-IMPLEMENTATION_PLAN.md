# miniplan v1: implementation plan

Source PRD: [#1](https://github.com/andysolomon/miniplan/issues/1). Task-level detail: [plans/miniplan-v1.md](../../plans/miniplan-v1.md). Progress: [miniplan-v1-progress.txt](miniplan-v1-progress.txt).

## 1. Product goal and scope boundaries

Build a Postplan-compatible draft service in TypeScript and Effect v4, running in a local kind cluster, and prove it with the unmodified `postplan@0.0.6` CLI. miniplan rehearses bigplan, the same service on cloud infrastructure, so each cluster part has a cloud counterpart.

In scope: API Key auth, Check, Upload, Versions, multi-page Drafts, serving, list, Favorite, download, delete, disable, and the cluster itself (server, Postgres, Garage, Secrets) described in Alchemy.

Out of scope: bigplan, any cloud resource, any public exposure.

## 2. Current baseline

The repo holds one empty initial commit. There is no code. The sources to build from are outside the repo:

- `postplan@0.0.6` on npm: the full MIT-licensed server and CLI source, used as the behavioural spec.
- `andysolomon/kind-app-template`: the Alchemy kind stack to copy (stateless server, no database).
- The `platform` repo: the app catalog where miniplan gets a row.
- `immanuel-peter/postplan`: an independent MIT service on Fastify, Postgres and Garage. A second reference for infra and testing patterns, never for the protocol.

## 3. Capability map

| Capability | Phase | Issue |
| --- | --- | --- |
| Server running in a dedicated kind cluster, health checks, CI | 1 | #2 |
| Postgres and Garage on persistent volumes, migration, storage boundary | 2 | #3 |
| Bootstrap Key, Bearer auth, `whoami`, mint and revoke, e2e runner | 3 | #4 |
| HTML Policy and `POST /api/check` | 4 | #5 |
| Single-page Upload, Versions, serving with CSP | 5 | #6 |
| Folder Upload and Page serving | 6 | #7 |
| List, Favorite, download, delete, disable | 7 | #8 |
| Exit gate, deferred-feature failures, README | 8 | #9 |
| Catalog and port-table rows in other repos | 9 | #10 |

## 4. Milestones

### Phase 1 - Walking skeleton (#2)

- **Goal:** one command brings up an Effect v4 server in its own cluster.
- **Deliverables:** pnpm workspace, `apps/server`, `infra/`, `Dockerfile`, `scripts/`, `NOTICE.md`, `AGENTS.md`, CI workflow with a Postgres service container.
- **Dependencies:** none.
- **Risks:** Effect v4 server API names differ from this plan; the port is taken.
- **Acceptance:** `pnpm infra:up` then `curl http://127.0.0.1:4210/healthz` prints `{"ok":true}`; CI green.

### Phase 2 - Postgres and Garage, with persistence (#3)

- **Goal:** state lives in the cluster and survives pod restarts.
- **Deliverables:** `infra/postgres.ts`, `infra/garage.ts` (self-bootstrapping, no init Job), `scripts/gen-env.mjs`, `scripts/test-db.sh`, the first migration, `DraftStorage`, `/livez`.
- **Dependencies:** Phase 1.
- **Risks:** memory on the host; Garage's single-node flags confirmed in help output only; the Postgres 18 data directory.
- **Acceptance:** seven tables exist; a marker row and object survive deleting both pods; deleting `postgres-0` does not restart the server pod; a second `infra:up` changes nothing.

### Phase 3 - API Key auth (#4)

- **Goal:** the CLI can authenticate.
- **Deliverables:** ids and hashing, API Key domain, Bearer middleware, three routes, `e2e/run.mjs`.
- **Dependencies:** Phase 2.
- **Risks:** the e2e run touching the real `~/.postplan`.
- **Acceptance:** `postplan whoami` exits 0; bad keys return 401; `~/.postplan` unchanged.

### Phase 4 - Check (#5)

- **Goal:** pages can be validated without publishing.
- **Deliverables:** `src/policy/html-policy.ts`, its table-driven tests, the check route, fixtures.
- **Dependencies:** Phase 3.
- **Risks:** the largest port; subtle divergence from upstream's rules.
- **Acceptance:** server Issues equal the CLI's offline validator's Issues for every fixture.

### Phase 5 - Upload and serve a single-page Draft (#6)

- **Goal:** a page goes up and comes back byte for byte.
- **Deliverables:** the upload transaction, the Receipt, the serving route with CSP and headers.
- **Dependencies:** Phase 4.
- **Risks:** an object written without its row, or the reverse; two uploads racing for one Version number.
- **Acceptance:** `curl <url> | cmp - fixture` exits 0; identical re-upload keeps Version 1; changed re-upload makes Version 2; two changed uploads at once become Versions 2 and 3.

### Phase 6 - Multi-page Drafts (#7)

- **Goal:** a folder of linked pages works.
- **Deliverables:** page-path rules, `draft_pages` writes, Page resolution in serving.
- **Dependencies:** Phase 5.
- **Risks:** path edge cases (reserved names, directory indexes).
- **Acceptance:** `/details`, `/details.html` and `/docs/` serve the right files; bad folders are refused.

### Phase 7 - Manage Drafts (#8)

- **Goal:** Drafts can be listed, favorited, downloaded, deleted and disabled.
- **Deliverables:** five routes and their domain functions.
- **Dependencies:** Phase 5. Parallel with Phase 6.
- **Risks:** leaking another Account's Drafts.
- **Acceptance:** `postplan list`, `favorite` and `download` pass in e2e; cross-Account calls return 404.

### Phase 8 - Exit gate (#9)

- **Goal:** miniplan is verified.
- **Deliverables:** complete e2e suite, persistence step, 503 web routes, Slug refusal, README.
- **Dependencies:** Phases 6 and 7.
- **Risks:** the fresh-clone run exposing hidden local state.
- **Acceptance:** the five gate commands exit 0 from a fresh clone.

### Phase 9 - Register miniplan elsewhere (#10)

- **Goal:** the ports and the app are recorded where other apps look.
- **Deliverables:** one pull request in `platform`, one in `kind-app-template`.
- **Dependencies:** Phase 1. Needs a person.
- **Risks:** a platform plan that shows unrelated changes.
- **Acceptance:** `bun run plan` creates nothing for miniplan; the port row is merged.

## 5. Out of scope and deferred

- Web sign-in, the dashboard and `postplan auth login` (routes return 503).
- Slugs, wildcard draft subdomains, Flags beyond an empty set, rate limits.
- Cloudflare tunnel and Tailscale exposure.
- External Secrets from Infisical.
- Backups: `infra:down` deletes every Draft.
- Cleanup of orphaned objects, and migrations as a separate deploy step.
- A miniplan CLI.

## 6. Immediate next steps

1. Approve this plan, or change the slices in the issues.
2. Start Phase 1 on `feat/W-000001-walking-skeleton` (issue #2).
3. Phase 9 can start as soon as Phase 1 merges; Phases 6 and 7 can run in parallel after Phase 5.
