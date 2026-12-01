# Plan: miniplan v1

> Source PRD: [#1](https://github.com/andysolomon/miniplan/issues/1)
> Vocabulary: [GLOSSARY.md](../GLOSSARY.md). Decisions: [docs/adr/](../docs/adr/).
> Progress: [docs/archive/miniplan-v1-progress.txt](../docs/archive/miniplan-v1-progress.txt).

Nine phases, one per slice issue. Each phase is a tracer bullet: it cuts through infra, server, tests and the end-to-end suite, and can be demonstrated alone. No code is written until this plan is approved.

## Architectural decisions

- **Protocol:** the HTTP API of `postplan@0.0.6`. The upstream source is the spec. Fetch it with `scripts/fetch-upstream.sh` into the gitignored `.upstream/` folder and read `package/src/` before porting anything.
- **Second reference:** [immanuel-peter/postplan](https://github.com/immanuel-peter/postplan) (MIT) is an independent Postplan-like service on Fastify, Postgres and Garage. Its API is its own (`/api/v1`, multipart, `If-Match`), so it is never the protocol spec. We take four things from it and one test idea, listed under "Learned from the second reference" below.
- **Routes (v1):**

  | Route | Phase |
  | --- | --- |
  | `GET /livez`, `GET /healthz`, `GET /readyz` | 1, 2 |
  | `GET /api/me`, `POST /api/api-keys`, `POST /api/api-keys/:apiKeyId/revoke` | 3 |
  | `POST /api/check` | 4 |
  | `POST /api/uploads` | 5, 6 |
  | `GET /d/:ref/`, `/raw`, `/v/:n/raw`, Page paths | 5, 6 |
  | `GET /api/drafts`, `POST /api/drafts/:ref/favorite`, `GET /api/drafts/:ref/source`, `DELETE /api/drafts/:draftId`, `POST /api/drafts/:draftId/disable` | 7 |
  | `GET /`, and 503 on `/auth/*`, `/dashboard*`, `/cli/auth*` | 8 |

- **Schema:** upstream's seven tables (`accounts`, `api_keys`, `drafts`, `draft_versions`, `draft_pages`, `upload_events`, `identities`), ported verbatim as one migration. Unused columns stay, so bigplan's deferred features need no migration.
- **Key models:** Draft (12-character id), Version (numbered per Draft, content hash), Page (path inside a Version), Account, API Key (SHA-256 hash stored, secret shown once).
- **Auth:** `Authorization: Bearer <api key>`. The Bootstrap Key comes from `POSTPLAN_BOOTSTRAP_API_KEY`. No web sign-in.
- **Storage boundary:** one Effect service, `DraftStorage`, with `put` and `get`. An S3 layer talks to Garage; an in-memory layer serves tests. Nothing else imports the S3 client.
- **Config:** upstream's environment variable names, read through Effect `Config`. `POSTPLAN_PUBLIC_BASE_URL` is `http://127.0.0.1:4210`.
- **Stack:** Node 24, pnpm, TypeScript 7. `effect`, `@effect/platform-node`, `@effect/sql-pg` and `@effect/vitest` pinned exactly at `4.1.7`. `effect@4.1.7` exports `effect/http`, `effect/http-api`, `effect/sql`, `effect/schema` and `effect/testing`; every other API name in this plan must be checked against the installed package before use.
- **Infra:** Alchemy `2.0.0-beta.87` with `@alchemy.run/kubernetes`, copied from `andysolomon/kind-app-template`. Cluster `miniplan`, namespace `miniplan`, host 4210, node port 30210, registry 5030, `publish: 'none'`.
- **Test strategy:**
  - Unit (`vitest`, `@effect/vitest`): pure modules, the HTML Policy above all.
  - Integration: the server layer against a real Postgres named by `TEST_DATABASE_URL`, and the in-memory `DraftStorage`. Each test file creates, migrates and drops its own throwaway database, so files run in parallel and leave nothing behind. Without the variable the Postgres-backed files are skipped locally; in CI a missing variable is an error, so they can never skip silently.
  - End to end (`pnpm e2e`): `npx -y postplan@0.0.6` against the cluster, with `POSTPLAN_API_URL`, `POSTPLAN_API_KEY` and a temporary `HOME`. This is the only test of the S3 layer and of wire compatibility.

## Learned from the second reference

| Lesson | Where it lands |
| --- | --- |
| Garage needs no init Job. `garage server --single-node --default-bucket` creates the layout, the key and the bucket from `GARAGE_DEFAULT_BUCKET`, `GARAGE_DEFAULT_ACCESS_KEY` and `GARAGE_DEFAULT_SECRET_KEY`. Both flags were confirmed in `dxflrs/garage:v2.6.0` with `garage server --help`. Its `garage.toml` (sqlite engine, replication factor 1) and its `/garage status` health command are the starting point. | Phase 2, task 2.3 |
| One throwaway database per integration test file through `TEST_DATABASE_URL`, a Postgres service container in CI, and a hard failure when CI lacks the variable. | Test strategy, tasks 1.7 and 2.8 |
| Liveness must not depend on the database. Its `/healthz` has no dependencies and `/readyz` reports each one. Upstream's `/healthz` runs `SELECT 1`, so we keep that route as upstream has it and add `/livez` for the startup and liveness probes. | Phase 2, task 2.7 |
| Test the Version-number lock. Upstream already locks the Draft row with `FOR UPDATE`, and so does this repo; a port can drop that silently, so two uploads at once are an explicit test. | Phase 5, tasks 5.2 and 5.5 |
| An agent guide in the repo (`AGENTS.md`) that states the rules a new session needs. | Phase 1, task 1.8 |

Noted for bigplan, not built here: its `hostess.yml` is a worked example of the cloud shape (managed Postgres with backups, a private object store, a tunnel, migrations as a deploy step), it records orphaned objects for later cleanup, and it serves Drafts on `*.localhost` subdomains with no DNS setup. On this machine `demo.miniplan.localhost` resolves to `::1` only, while the cluster port listens on `127.0.0.1`, so that would need an IPv4 answer or a second listener.

## Target layout

```
apps/server/src/main.ts                  entry, layer wiring
apps/server/src/config.ts                AppConfig
apps/server/src/http/                    app.ts, health.ts, api.ts, auth.ts, serve.ts, web-disabled.ts
apps/server/src/db/                      client.ts, migrations/0001_initial.ts
apps/server/src/storage/DraftStorage.ts  service, S3 layer, memory layer
apps/server/src/policy/html-policy.ts    pure HTML Policy
apps/server/src/domain/                  ids.ts, hash.ts, api-keys.ts, drafts.ts, uploads.ts, public-url.ts
apps/server/test/                        unit and integration tests, setup/postgres.ts
infra/                                   alchemy.run.ts, app.config.ts, cluster.ts, env.ts, secrets.ts,
                                         workload.ts, exposure.ts, postgres.ts, garage.ts
e2e/                                     run.mjs, fixtures/
scripts/                                 with-docker.sh, smoke.sh, public-url.sh, fetch-upstream.sh, gen-env.mjs
```

---

## Phase 1: Walking skeleton

**Issue:** [#2](https://github.com/andysolomon/miniplan/issues/2) (W-000001). **Branch:** `feat/W-000001-walking-skeleton`. **Blocked by:** none.
**User stories:** 1

### What to build

A pnpm workspace, an Effect v4 server that answers health checks, and the Alchemy stack that builds it and runs it in a dedicated kind cluster.

### Acceptance criteria

- [ ] `pnpm install --frozen-lockfile && pnpm typecheck && pnpm test` exit 0
- [ ] `pnpm infra:up` then `curl -fsS http://127.0.0.1:4210/healthz` prints `{"ok":true}`
- [ ] The port mapping is loopback only, the pod is non-root with three probes
- [ ] A taken port fails with a clear message; `pnpm infra:down` removes the cluster
- [ ] CI is green on the pull request

### Tasks

- [ ] 1.1 Workspace: `package.json` (scripts `dev`, `build`, `typecheck`, `test`, `infra:plan`, `infra:up`, `infra:down`, `url`, `smoke`), `pnpm-workspace.yaml`, `tsconfig.base.json`, `.gitignore`, `.dockerignore`, `.env.example`. Copy from the template and rename.
- [ ] 1.2 Server: `apps/server/package.json` with exact pins; `src/config.ts` (host, port); `src/http/health.ts` (`/livez`, `/healthz`, `/readyz`); `src/http/app.ts`; `src/main.ts`. Graceful shutdown on SIGTERM.
- [ ] 1.3 Tests: `apps/server/test/health.test.ts` asserts 200 and body for `/livez`, `/healthz` and `/readyz`.
- [ ] 1.4 Image: `Dockerfile`, two stages, `node:24-alpine`, non-root, `node dist/main.js` as PID 1.
- [ ] 1.5 Infra: copy `infra/*` and `scripts/with-docker.sh`, `smoke.sh`, `public-url.sh` from the template. Set `name: 'miniplan'`, `stackName: 'Miniplan'`, ports 4210 / 30210 / 5030. Add a port-in-use check before the cluster is created.
- [ ] 1.6 Upstream: `scripts/fetch-upstream.sh` (`npm pack postplan@0.0.6` into `.upstream/`), `NOTICE.md` with the MIT notice.
- [ ] 1.7 CI: `.github/workflows/ci.yml` runs install, typecheck and test on pull requests, with a `postgres:18.7` service container and `TEST_DATABASE_URL` set from the start.
- [ ] 1.8 `AGENTS.md`: upstream is the spec, every CLI call uses a temporary `HOME`, the daily commands, and where the glossary, ADRs and plan live.

---

## Phase 2: Postgres and Garage, with persistence

**Issue:** [#3](https://github.com/andysolomon/miniplan/issues/3) (W-000002). **Branch:** `feat/W-000002-cluster-state`. **Blocked by:** Phase 1.
**User stories:** 1, 2, 13

### What to build

Both stores in the cluster on persistent volumes, the Secret that carries credentials, the first migration, and health checks that reach both.

### Acceptance criteria

- [ ] Both StatefulSets are 1/1 and both volume claims are `Bound`
- [ ] Garage creates its own layout, key and bucket, and a second `pnpm infra:up` changes nothing
- [ ] Deleting `postgres-0` does not restart the server pod
- [ ] Secret values reach pods only through `envFrom`; `.env` is gitignored
- [ ] `\dt` lists the seven tables
- [ ] `/healthz` is 503 with the database down; `/readyz` also checks the bucket
- [ ] A marker row and a marker object survive `kubectl delete pod postgres-0 garage-0`

### Tasks

- [ ] 2.1 `scripts/gen-env.mjs`: write a `.env` with a random database password, S3 key pair and Bootstrap Key, only when `.env` is absent.
- [ ] 2.2 `infra/postgres.ts`: StatefulSet (`postgres:18.7`, 128Mi request), headless Service, volume claim, readiness probe with `pg_isready`.
- [ ] 2.3 `infra/garage.ts`: ConfigMap with `garage.toml` (sqlite engine, replication factor 1), StatefulSet (`dxflrs/garage:v2.6.0`, 64Mi request, command `/garage server --single-node --default-bucket`, env `GARAGE_DEFAULT_BUCKET`, `GARAGE_DEFAULT_ACCESS_KEY`, `GARAGE_DEFAULT_SECRET_KEY`, `GARAGE_RPC_SECRET` from the Secret), volumes for metadata and data, readiness by `/garage status`, Service on 3900. No init Job.
- [ ] 2.4 `infra/secrets.ts`, `infra/app.config.ts`: add the keys to `secretKeys`, build `DATABASE_URL` and `AWS_ENDPOINT_URL` from the in-cluster Service names. Wire both modules in `infra/alchemy.run.ts` before the workload.
- [ ] 2.5 `apps/server/src/db/client.ts` and `db/migrations/0001_initial.ts`: port the final schema from `.upstream/package/src/db.js`; run the migrator at start.
- [ ] 2.6 `apps/server/src/storage/DraftStorage.ts`: service, S3 layer (path-style, upstream's content type and cache header), memory layer.
- [ ] 2.7 `src/http/health.ts`: `/livez` with no dependencies, `SELECT 1` for `/healthz`, and `/readyz` reporting the database, the bucket and the migration version. `infra/workload.ts`: startup and liveness probes on `/livez`, readiness on `/readyz`.
- [ ] 2.8 Tests: `test/helpers/app.ts` (one throwaway database per file from `TEST_DATABASE_URL`, skip locally and fail in CI when unset), `scripts/test-db.sh` (start a local `postgres:18.7` on a spare loopback port and print the URL), `test/migrations.test.ts`, `test/storage.test.ts`, `test/health.test.ts`. Add the pod-restart checks to `scripts/smoke.sh`.

---

## Phase 3: API Key auth

**Issue:** [#4](https://github.com/andysolomon/miniplan/issues/4) (W-000003). **Branch:** `feat/W-000003-api-keys`. **Blocked by:** Phase 2.
**User stories:** 3, 4

### What to build

Bearer auth, the Bootstrap Key, `GET /api/me`, mint and revoke, and the first end-to-end steps.

### Acceptance criteria

- [x] The Bootstrap Key is inserted once and only its hash is stored
- [x] `postplan whoami` against the cluster exits 0
- [x] No key, an unknown key and a revoked key all return 401
- [x] A minted key works; revoking another Account's key returns 404
- [x] `pnpm e2e` runs with a temporary `HOME` and leaves `~/.postplan` untouched

### Tasks

- [x] 3.1 `src/domain/ids.ts`, `src/domain/hash.ts`: 12-character draft ids, 20-character internal ids, SHA-256, 32-byte base64url secrets. Unit tests.
- [x] 3.2 `src/domain/api-keys.ts`: bootstrap insert, find by hash, mint, revoke, `last_used_at`.
- [x] 3.3 `src/http/auth.ts`: Bearer middleware that yields the Account or fails with 401.
- [x] 3.4 `src/http/api.ts`: define `me`, `createApiKey`, `revokeApiKey` with `effect/http-api` and `effect/schema`, in upstream's JSON shapes.
- [x] 3.5 `test/api-keys.test.ts`: the six cases in the issue.
- [x] 3.6 `e2e/run.mjs` and the `e2e` script: temp `HOME`, env from `.env`, step runner that prints one pass line per step. First step: `whoami`.

---

## Phase 4: Check

**Issue:** [#5](https://github.com/andysolomon/miniplan/issues/5) (W-000004). **Branch:** `feat/W-000004-check`. **Blocked by:** Phase 3.
**User stories:** 5

### What to build

The HTML Policy as a pure module and `POST /api/check` on top of it.

### Acceptance criteria

- [x] One passing unit test per accepted construct and per rejected construct, with code, line and column
- [x] `postplan check --json` reports the Account and limits
- [x] `postplan check e2e/fixtures/bad.html --json` exits non-zero and publishes nothing
- [x] A body over the limit is refused before parsing
- [x] Server Issues equal the CLI's offline validator's Issues for every fixture

### Tasks

- [x] 4.1 `src/policy/html-policy.ts`: port `.upstream/package/src/html-policy.js` on `parse5`. Pure function from Pages and capabilities to Issues, title, content hash and content signals.
- [x] 4.2 `test/html-policy.test.ts`: table-driven, one row per rule.
- [x] 4.3 `src/http/api.ts`: `check` endpoint; body parsed after auth with a limit from the caller's budget; capabilities with empty Flags.
- [x] 4.4 `e2e/fixtures/`: `plan.html`, `scripted.html`, `bad.html`. Add the `check` steps and the offline comparison to `e2e/run.mjs`.

### Found while porting

- Upstream 0.0.6 has no rule for `<base>`: only a `javascript:` URL in its `href` is refused. The CLI's offline validator accepts it, so miniplan does too, and a unit test records that.
- "Over the limit" means over the read limit, `6 × maxBytes + 1 MiB` (25 MiB by default), as upstream's `uploadJson` has it. That body gets 413 before it is parsed. A 5 MiB page is read and answered 200 with a `too-large` Issue. Both were checked against upstream's own server.
- `/api/check` answers 401 with upstream's Upload messages (`requireUploadAuth`), not the generic one.

---

## Phase 5: Upload and serve a single-page Draft

**Issue:** [#6](https://github.com/andysolomon/miniplan/issues/6) (W-000005). **Branch:** `feat/W-000005-upload-serve`. **Blocked by:** Phase 4.
**User stories:** 6, 7

### What to build

`POST /api/uploads` for one page, Versions with content-hash idempotency, and the draft routes that serve the bytes back.

### Acceptance criteria

- [x] `postplan upload e2e/fixtures/plan.html --new --json` returns `"ok": true` with a URL under `http://127.0.0.1:4210/d/`
- [x] `curl <url> | cmp - e2e/fixtures/plan.html` exits 0
- [x] `/raw`, `/v/1/raw`, the single-page root served with 200 as upstream serves it, the `X-Postplan-*` headers and both CSP forms are asserted
- [x] Identical content keeps Version 1; changed content makes Version 2 and Version 1 stays addressable
- [x] Two changed uploads at once become Versions 2 and 3, with no server error
- [x] A failing page returns 422 and stores nothing; unknown and foreign Drafts return 404

### Tasks

- [x] 5.1 `src/domain/public-url.ts`: build `publicUrl`, `rawUrl` and the version URL from `POSTPLAN_PUBLIC_BASE_URL`, non-wildcard form. Unit tests.
- [x] 5.2 `src/domain/uploads.ts`: the upload transaction (find or create Draft, lock its row with `FOR UPDATE`, compare hashes, next Version number, put object, insert Version and upload event, set Current Version). Put the object before the commit.
- [x] 5.3 `src/http/api.ts`: `upload` endpoint returning upstream's Receipt; 422 with Issues.
- [x] 5.4 `src/http/serve.ts`: catch-all on the plain router, registered after the API; Draft lookup, Version pinning, redirect, headers, CSP.
- [x] 5.5 `test/uploads.test.ts`, `test/serve.test.ts`: the cases in the issue, including two changed uploads to one Draft at the same time.
- [x] 5.6 `e2e/run.mjs`: upload, byte comparison, identical re-upload, changed re-upload.

### Found while porting

- Upstream serves a single-page Draft at `/d/<id>` as it is. It redirects to `/d/<id>/` only for a multi-page Version, so that relative links between Pages resolve. The Receipt's `url` has no trailing slash, and `curl -fsS <url> | cmp` would fail on a redirect. miniplan follows upstream, and a test asserts the 200.
- The CLI's Receipt names the Version `versionNumber`, not `version`.
- `insertVersion` and `serveDraft` are each one upstream function, so both were ported whole. The `draft_pages` writes and the Page resolution of Phase 6 (tasks 6.2 and 6.3) landed here. Phase 6 still owns their tests, the report fixture and the folder steps in e2e.
- Upstream sets `Cache-Control: no-store` and `X-Content-Type-Options: nosniff` on every response (`noStoreHeaders`). miniplan does the same with one global router middleware.
- `POSTPLAN_PUBLIC_BASE_URL` is set in `infra/workload.ts` from `hostPort`. Without it, a Receipt uses the address the request came in on, as upstream does.
- One pair of concurrent Uploads can miss the race by luck: with the lock removed, a single pair passed once. The test runs ten pairs, which failed three runs out of three without the lock.

---

## Phase 6: Multi-page Drafts

**Issue:** [#7](https://github.com/andysolomon/miniplan/issues/7) (W-000006). **Branch:** `feat/W-000006-multi-page`. **Blocked by:** Phase 5.
**User stories:** 8

### What to build

Folder upload, extra Pages per Version, and serving by file name, clean URL and directory index.

### Acceptance criteria

- [x] A folder upload's Receipt lists every Page
- [x] `/details.html`, `/details` and `/docs/` serve the right files; `/docs` redirects; `/v/1/details` pins
- [x] A folder without `index.html`, a reserved Page path, and more than 50 Pages are each refused

### Tasks

- [x] 6.1 `src/policy/html-policy.ts`: page-path rules, the combined hash and the page limit from upstream's `validateUpload`. Landed with Phase 4.
- [x] 6.2 `src/domain/uploads.ts`: write `draft_pages` rows and one object per extra Page. Landed with Phase 5.
- [x] 6.3 `src/http/serve.ts`: resolve Page paths, clean URLs and directory indexes. Landed with Phase 5.
- [x] 6.4 `test/multi-page.test.ts`, `e2e/fixtures/report/`, and the folder steps in `e2e/run.mjs`.

### Found while porting

- The HTML Policy port of Phase 4 already held `validateUpload` whole, page paths and limits included, so Phase 6 added tests and no server code.
- The combined hash sorts its manifest, so a folder sent in a different order is the same Version.
- The online and offline comparison in e2e now checks `report/` too, so the folder path of both validators is compared.

---

## Phase 7: Manage Drafts

**Issue:** [#8](https://github.com/andysolomon/miniplan/issues/8) (W-000007). **Branch:** `feat/W-000007-manage-drafts`. **Blocked by:** Phase 5. Can run in parallel with Phase 6.
**User stories:** 9, 10, 11

### What to build

List, Favorite, download, delete and disable.

### Acceptance criteria

- [x] `postplan list` shows the Account's Drafts, Favorites first
- [x] `postplan download <url>` never overwrites, and the file uploads back to the same Draft
- [x] A deleted Draft returns 404; a Disabled Draft stops serving and keeps its row
- [x] Every route refuses another Account's Draft

### Tasks

- [x] 7.1 `src/domain/drafts.ts`: the list query from `.upstream/package/src/drafts.js`, favorite, soft delete, disable.
- [x] 7.2 `src/http/api.ts`: `listDrafts`, `favorite`, `source`, `deleteDraft`, `disableDraft`.
- [x] 7.3 `src/http/serve.ts`: deleted and Disabled Drafts. Landed with Phase 5.
- [x] 7.4 `test/drafts.test.ts` with two Accounts; `list`, `favorite`, `unfavorite` and `download` steps in `e2e/run.mjs`.

### Found while porting

- Serving already skipped deleted and Disabled Drafts, because Phase 5 ported `findPublicDraftVersion` whole. It moved to `src/domain/drafts.ts` so the source route can use it too.
- `GET /api/drafts/:ref/source` needs no key, as upstream has it: Drafts are public. A key only sets `owned`, and a key that does not authenticate counts as none instead of answering 401.
- A refused favorite says "Draft not found on your account."; delete and disable say "Draft not found.". Both are upstream's strings.
- Disabling a Draft keeps it in `GET /api/drafts`, marked `disabled`. Deleting removes it and frees its Slug.
- The CLI's `download` names the file `<id>-v<n>.html` and adds `-2` on the second run in the same folder.

---

## Phase 8: Exit gate

**Issue:** [#9](https://github.com/andysolomon/miniplan/issues/9) (W-000008). **Branch:** `feat/W-000008-exit-gate`. **Blocked by:** Phases 6 and 7.
**User stories:** 12, 13, and the gate for 1 to 11

### What to build

The full end-to-end suite, the persistence check, clean failures for deferred features, and the README.

### Acceptance criteria

- [x] From a fresh clone: `pnpm install && pnpm typecheck && pnpm test && pnpm infra:up && pnpm e2e` all exit 0
- [x] Drafts are byte-identical after the server, `postgres-0` and `garage-0` pods are deleted and return
- [x] The web routes return 503; `--slug` is refused with upstream's message
- [x] The README is complete and every command in it was run

### Tasks

- [x] 8.1 `src/http/web.ts`: 503 for the web routes, and the home page at `/`.
- [x] 8.2 `src/http/api.ts`: refuse a Slug with upstream's `slugRequestProblem` status and message.
- [x] 8.3 `e2e/run.mjs`: the deferred-feature steps and the persistence step.
- [x] 8.4 `README.md`: prerequisites, commands, ports, CLI setup, deferred features, cloud counterparts.
- [x] 8.5 Run the gate from a fresh clone and record the output in the pull request.

### Found while building

- `postplan auth login` never requests `/cli/auth`. It prints the URL and waits for a pasted key, so the e2e step checks two things: the CLI exits 1 with "No key entered. Nothing saved." when its input is closed, and the URL it printed answers 503.
- Alchemy returns once the objects are applied. On a new cluster the pods are still pulling images, so `pnpm e2e` straight after `pnpm infra:up` could not reach the server. `infra:up` now ends with `scripts/wait-ready.sh`, which waits for the rollout and for `/readyz`.
- `POST /auth/sign-out` is not behind upstream's `requireConfigured`, so it answers 302 and clears the cookie instead of 503.
- `upload` writes a mapping file under `~/.postplan/drafts/`, keyed by API URL and path. It never changes credentials. The README says so and suggests a temporary `HOME`.

---

## Phase 9: Register miniplan elsewhere

**Issue:** [#10](https://github.com/andysolomon/miniplan/issues/10) (W-000009). **HITL.** **Blocked by:** Phase 1.
**User stories:** 13

### What to build

A catalog row in the `platform` repo and a port row in the template. Both are pull requests in other repos and need a person to read the platform plan.

### Acceptance criteria

- [x] `catalog/apps.ts` has a miniplan row with `runtime: "kind"` and `provision: false`; `bun run plan` creates nothing for it
- [x] `PORTS.md` in `kind-app-template` lists 4210 / 30210 / 5030 for miniplan

### Tasks

- [x] 9.1 Platform repo: add the row, run `bun run typecheck`, `bun test` and `bun run plan`, open a pull request.
- [x] 9.2 Template repo: add the row, open a pull request.

Merged as [platform#10](https://github.com/andysolomon/platform/pull/10) (`clouds: []`, since miniplan serves on loopback only; `Plan: no changes` locally and in CI) and [kind-app-template#1](https://github.com/andysolomon/kind-app-template/pull/1). Nothing was deployed.

---

## Waves

Waves are computed, not assigned. The status page reads each story's blockers from GitHub and puts it in a wave:

- Wave 1 is every unbuilt story whose blockers are all built: it can start now.
- A story's wave is one more than the latest wave among its unbuilt blockers.
- Stories in one wave can run side by side, each on its own branch and worktree. A story needs only its own blockers, not the whole wave before it.
- The story to start first is the next one on the longest chain, the chain that sets the finish date.

Waves therefore shift as stories merge. The page is at https://61xmf7ey4te0.postplan.dev and is rebuilt by `.github/workflows/status-page.yml` from `scripts/status-page/`.

Two limits apply inside a wave:

- The machine holds one miniplan cluster on one set of ports. Cluster and end-to-end checks run one story at a time.
- W-000006 (#7) and W-000007 (#8) both change `apps/server/src/http/serve.ts` and `e2e/run.mjs`. Merge one, then rebase the other.

For the page to see a story, the story must be a sub-issue of the PRD (#1), its blockers must be recorded as GitHub "blocked by" links, and it needs a `size:` label.

---

## Acceptance criteria mapping

| PRD user story | Phase | How verified |
| --- | --- | --- |
| 1 One command brings it up | 1, 2 | `pnpm infra:up`, smoke |
| 2 Data survives restarts | 2, 8 | Pod-deletion checks |
| 3 `whoami` works | 3 | e2e |
| 4 Mint and revoke keys | 3 | Integration |
| 5 Check with Issues | 4 | Unit, e2e |
| 6 Upload returns bytes unchanged | 5 | e2e `cmp` |
| 7 Versions and safe retries | 5 | Integration, e2e |
| 8 Folder of Pages | 6 | Integration, e2e |
| 9 List and Favorite | 7 | e2e |
| 10 Delete and disable | 7 | Integration |
| 11 Download and re-upload | 7 | e2e |
| 12 Deferred features fail cleanly | 8 | Integration, e2e |
| 13 Cloud counterparts, config-only move | 2, 8, 9 | README, storage boundary |

## Risks and notes

- **Memory.** About 4 GB of 15 GB was free with four kind clusters running. Stop an idle cluster before Phase 2 if pods stay `Pending` or get OOM-killed.
- **Effect v4 names.** Only the export paths were verified. Each phase checks the APIs it uses against `node_modules/effect`.
- **Garage bootstrap.** The single-node flags were confirmed in the v2.6.0 binary's help, not run. A second `infra:up` is part of Phase 2's criteria.
- **Postgres 18 data directory.** From memory, not checked: the 18 image moved its data directory under `/var/lib/postgresql`. Read the image docs before mounting the volume.
- **Orphaned objects.** A put that succeeds before a failed commit leaves an unreferenced object. It is harmless here and cleanup is left to bigplan.
- **Real Postplan credentials.** The upstream CLI writes to `~/.postplan`. Every CLI call in tests and e2e sets a temporary `HOME`.
- **Upstream is the spec.** Where this plan and `.upstream/package/src/` disagree, upstream wins for anything the CLI can observe.
