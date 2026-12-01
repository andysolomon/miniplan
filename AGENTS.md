# miniplan

A Postplan-compatible draft service in TypeScript and Effect v4, running in a local kind cluster. It rehearses bigplan, the same service on cloud infrastructure.

Read first: `GLOSSARY.md` (use these terms exactly), `docs/adr/` (three decisions that explain the odd parts), `README.md` (setup and commands) and `plans/miniplan-v1.md` (phases, tasks, file paths). v1 is complete: its exit gate passed on 2026-12-01, and the milestone plan and progress checklist are in `docs/archive/`. bigplan starts in a new PRD.

## Rules

- **Upstream is the spec.** miniplan speaks the wire protocol of `postplan@0.0.6`. Run `pnpm upstream` and read `.upstream/package/src/` before porting a feature. Where the plan and upstream disagree, upstream wins for anything the CLI can observe.
- **Never touch the real credentials.** The Postplan CLI writes to `~/.postplan` and ours to `~/.miniplan`. Every CLI call in a test or script sets `HOME` to a temporary folder and passes the API URL and key (`POSTPLAN_*` or `MINIPLAN_*`). In a test, set `process.env.HOME` and never replace `process.env` itself: `os.homedir()` stops following a replaced one, and writes would land in the real home folder.
- **Check Effect APIs against the installed package.** Effect v4 is new. Read `node_modules/effect/ai-docs/src/` (worked examples) and the `.d.ts` files before using an API. Do not rely on memory of Effect v3.
- **Pins are exact.** `effect` and the `@effect/*` packages stay at `4.1.7`, Alchemy at `2.0.0-beta.87`. Upgrades are their own change.
- **Relative imports end in `.ts`.** Node runs the source directly in development; the build rewrites the extensions.
- **Infra is Alchemy only.** No kind config file, no Helm, no YAML manifests. Add Kubernetes objects as `Kubernetes.Manifest` in `infra/`.
- **The status page is the shared picture.** https://61xmf7ey4te0.postplan.dev is linked from every issue and shows what is built, the waves of stories that can run side by side, the schedule and the process before and after. It rebuilds from GitHub when a pull request merges (`scripts/status-page/`, `.github/workflows/status-page.yml`). For it to see a story, make the story a sub-issue of the PRD (#1), record its blockers as GitHub "blocked by" links, give it a `size:` label, and write `Closes #<issue>` in its pull request.
- **Waves are computed.** Wave 1 is every story whose blockers are all built. A story needs only its own blockers, not the whole wave before it. Start the story on the longest chain first.
- **Stage files by name.** `main` gained its `.gitignore` with slice 1; on a branch cut before that, `git add -A` sweeps in `node_modules`. Check `git status` before committing.
- **One slice, one branch, one pull request.** Branch `feat/W-00000N-<slug>`, body `Closes #<issue>`. Every acceptance criterion in the issue has a `Verify:` line; run it and say what happened.

## Commands

pnpm 12.9.1 and Node 24 or newer. Without a global pnpm, `npx -y pnpm@12.9.1 <command>` works.

```sh
pnpm install
pnpm dev          # server on :3000, TypeScript run by Node
pnpm typecheck
pnpm test
pnpm build

pnpm infra:plan   # what would change
pnpm infra:up     # fill .env (env:gen), create or update the kind cluster "miniplan", wait for /readyz
pnpm infra:down   # delete the cluster and every Draft in it
pnpm url          # print the address
pnpm smoke        # /livez, /healthz, /readyz
pnpm e2e          # the postplan@0.0.6 CLI and our miniplan CLI against the cluster, in a temporary HOME
pnpm restart-check  # marker row and object survive pod restarts; a Postgres outage never restarts the server
pnpm env:gen      # add missing credentials to the gitignored .env; never changes a set key
pnpm upstream     # fetch postplan@0.0.6 into .upstream/
```

Integration tests need a Postgres. Each test file creates, migrates and drops its own `miniplan_test_*` database through `TEST_DATABASE_URL`. Without it they skip locally and fail in CI.

```sh
export TEST_DATABASE_URL=$(./scripts/test-db.sh)   # throwaway postgres:18.7 on a spare loopback port
pnpm test
./scripts/test-db.sh stop
```

After `infra:up` the server is at http://127.0.0.1:4210 (node port 30210, registry 5030).

```sh
kubectl --context kind-miniplan -n miniplan get pods
kubectl --context kind-miniplan -n miniplan logs deploy/miniplan -f
kubectl --context kind-miniplan -n miniplan exec postgres-0 -- psql -U miniplan -c '\dt'
kubectl --context kind-miniplan -n miniplan exec garage-0 -- /garage bucket list
```

Postgres and Garage run as StatefulSets on volumes that survive pod restarts, not `infra:down`. Credentials live in `.env` and reach pods only through Secrets (`envFrom`).

## Layout

```
apps/server   Effect v4 HTTP server: db/ (client, migrations), storage/ (DraftStorage), http/
packages/cli  the miniplan CLI (npm `miniplan`): zero runtime dependencies, state in ~/.miniplan
infra         Alchemy stack: cluster, namespace, secrets, postgres, garage, workload, exposure. Knobs in app.config.ts.
scripts       preflight, wait-ready, smoke, restart-check, gen-env, test-db, public-url, fetch-upstream, Docker wrapper
docs          ADRs, and the archived v1 milestone plan and progress checklist
plans         the task-level plan
```
