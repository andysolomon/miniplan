# miniplan

A draft service that speaks the wire protocol of [Postplan](https://www.npmjs.com/package/postplan) `0.0.6`, written in TypeScript and Effect v4 and running in a local kind cluster, with its own CLI, `miniplan`. You can check a page, upload it and get back a URL that serves the exact bytes you uploaded. The unmodified Postplan CLI works against it too.

miniplan rehearses **bigplan**, the same service on cloud infrastructure. Each part of the cluster has a cloud counterpart (see the table at the end), and moving to the cloud should need configuration only.

## Prerequisites

- Docker, running
- [kind](https://kind.sigs.k8s.io/), `kubectl` and `curl`
- Node 24 or newer
- pnpm 12.9.1. Without a global pnpm, `npx -y pnpm@12.9.1 <command>` works in place of `pnpm <command>`.

Host ports 4210 and 5030 on 127.0.0.1 must be free. `pnpm infra:up` checks before it creates anything.

## Start

From a fresh clone:

```sh
pnpm install
pnpm check
pnpm infra:up
pnpm e2e
```

`pnpm infra:up` fills a gitignored `.env` with random credentials, creates the kind cluster `miniplan` with Postgres, Garage and the server, waits until `/readyz` answers 200, and prints the address: `http://127.0.0.1:4210`. The first run builds the image and pulls Postgres and Garage, so it can take a few minutes.

`pnpm check` is the gate, and CI runs it: the repo rules (`pnpm lint`), the typecheck and every test. It starts a throwaway `postgres:18.7` on a spare loopback port for the Postgres-backed tests and removes it afterwards. `pnpm test` alone skips those tests unless `TEST_DATABASE_URL` names a Postgres; `./scripts/test-db.sh` starts one and prints its URL, and `./scripts/test-db.sh stop` removes it.

## Daily commands

| Command | What it does |
| --- | --- |
| `pnpm infra:up` | Create or update the cluster. Run it again after a code change to rebuild and roll out the server. |
| `pnpm infra:plan` | Show what `infra:up` would change. |
| `pnpm infra:down` | Delete the cluster and every Draft in it. |
| `pnpm cf:plan` | Show what `cf:deploy` would change on Cloudflare + Neon. |
| `pnpm cf:deploy` | Deploy miniplan to Cloudflare Workers + R2 + Hyperdrive + Neon via Alchemy. |
| `pnpm cf:destroy` | Destroy the Cloudflare + Neon deployment. |
| `pnpm url` | Print the address. |
| `pnpm smoke` | Check `/livez`, `/healthz` and `/readyz`. |
| `pnpm e2e` | Drive the `postplan@0.0.6` CLI and our `miniplan` CLI against the cluster (see below). |
| `pnpm restart-check` | Stop Postgres for 40 seconds and delete the store pods: the server must go not ready without restarting, and a marker row and object must survive. |
| `pnpm dev` | Run the server on :3000 with Node, outside the cluster. It needs `DATABASE_URL` and the `AWS_*` variables. |
| `pnpm check` | Run the repo rules, the typecheck and every test, on a throwaway Postgres. |
| `pnpm lint`, `pnpm typecheck`, `pnpm test`, `pnpm build` | The parts of the gate, and the build. |
| `pnpm env:gen` | Add missing credentials to `.env`. It never changes a key that is already set. |
| `pnpm upstream` | Fetch the `postplan@0.0.6` source into `.upstream/`. It is the spec: read it before porting a feature. |

To look inside the cluster:

```sh
kubectl --context kind-miniplan -n miniplan get pods
kubectl --context kind-miniplan -n miniplan logs deploy/miniplan
kubectl --context kind-miniplan -n miniplan exec postgres-0 -- psql -U miniplan -c '\dt'
kubectl --context kind-miniplan -n miniplan exec garage-0 -- /garage bucket list
```

## Ports

| Port | What listens |
| --- | --- |
| 127.0.0.1:4210 | The server, through the kind node port |
| 30210 | The node port inside the cluster |
| localhost:5030 | The image registry the cluster pulls from |
| 3000 | The server inside its pod, and `pnpm dev` |

The ports are recorded in the kind-app-template's `PORTS.md`, so no other kind app takes them.

### Open Drafts from your other devices

To open Drafts on a phone or another machine on your tailnet, proxy the port with Tailscale and tell miniplan the address, so Receipts name it:

```sh
tailscale serve --bg --https=8477 http://127.0.0.1:4210
echo 'MINIPLAN_PUBLIC_BASE_URL=https://<machine>.<tailnet>.ts.net:8477' >> .env
pnpm infra:up
```

The address is reachable from your tailnet only. `tailscale serve --https=8477 off` stops it.

## The miniplan CLI

`packages/cli` is our own client, published to npm as `miniplan`. Until it is published (#27), run it from this repo:

```sh
pnpm build
node packages/cli/dist/main.js auth login
```

`auth login` prints the key page's address. Open it, press "Generate a new miniplan API key", and paste the `MP_…` key at the prompt. The key is saved in `~/.miniplan`, never `~/.postplan`. Then:

```sh
node packages/cli/dist/main.js whoami
node packages/cli/dist/main.js check e2e/fixtures/plan.html
node packages/cli/dist/main.js upload e2e/fixtures/plan.html
node packages/cli/dist/main.js list
```

Without `--api-url` it talks to `http://127.0.0.1:4210`. Pass `--api-url https://<machine>.<tailnet>.ts.net:8477` once at login to use the tailnet address. Every command is in [packages/cli/README.md](packages/cli/README.md); it adds `delete` and `disable` to what the Postplan CLI has.

## The dashboard

http://127.0.0.1:4210/dashboard, "My drafts", lists the Bootstrap Account's Drafts by repository, with Favorites first. Open a Draft from its title, mark it as a Favorite with the star, and see its Versions under Details. It has no sign-in and opens only in a browser on the machine itself: a request that came through a proxy, such as `tailscale serve`, gets 403 "Only on the machine itself". The same `keyPage` switch as the key page applies.

## Groups

http://127.0.0.1:4210/groups is Greatplan: make a Group there, then make an invite link for each person. A link works once, for 7 days. Whoever opens it gives a name, becomes a Member with an Account of their own, and stays signed in on that browser for a year. A lost browser needs a new invite, which makes a new Account.

Invite links use `MINIPLAN_PUBLIC_BASE_URL` when it is set, so set it before you invite someone on another machine (see `tailscale serve` below). On that address `/groups` and the key page ask for a session, and the dashboard does not open at all: only a browser on the machine itself, with no session, acts as the owner. The server counts a request as from the machine itself when its `Host` is loopback and it has none of `X-Forwarded-For`, `X-Forwarded-Host`, `X-Real-IP` and `Forwarded`. `tailscale serve` adds them. **A proxy that adds none of them, such as nginx with its defaults, makes every visitor the owner**, so do not put one in front.

Share a page with a Group from the CLI, with a key of the Account that owns the Draft:

```sh
node packages/cli/dist/main.js groups
node packages/cli/dist/main.js publish plan.md --group "Checkout" --note "Ready to read"
node packages/cli/dist/main.js share <draft> --group "Checkout" --note "Ready to read"
node packages/cli/dist/main.js unshare <draft> --group "Checkout"
```

`publish` uploads an `.html` or Markdown file and shares it in one step; `share` shares a Draft you already uploaded. Sharing it again changes the note. A Draft that is deleted or disabled leaves the Group.

A Group opens on the first Draft you have not read. The button under it marks that Version as read and goes to the next one; J and K move through the list without marking anything. They do nothing while the focus is inside the Draft. A new Version makes the Draft unread again, and then the Reader shows the words that changed since the Version you read: removed words are struck through and added words are underlined. "Whole Draft" above it shows the framed Draft instead. If the two Versions are too large to compare (together more than 4 MiB of changed Pages, 200,000 words or 60,000 paragraphs), it says so and links to both. The list asks the server for changes every 10 seconds while the tab is in front, and the Draft you are reading stays where it is. People and invites are at `/groups/<group>/people`. The Draft is framed and cannot reach the page around it, so a link inside it to another site may not open there: select the Draft's title to open it on its own page.

Sharing does not change who can open a Draft: it stays public to anyone with its link.

The `keyPage` switch turns the Group pages on and off too.

## Point the Postplan CLI at miniplan

The CLI reads `POSTPLAN_API_URL` and `POSTPLAN_API_KEY`. Pass both on each call. Do not run `postplan auth set` or `postplan auth login` against miniplan: both write `~/.postplan/credentials.json` and would replace the credentials you use for the real Postplan.

Get a key from the "Connect your CLI" page at http://127.0.0.1:4210/cli/auth: press "Generate a new miniplan API key" and copy it. Minted keys start with `MP_`. Give the key a name of up to 60 characters, such as "builder", or leave the name empty to get `CLI · <date>`. Revoke keys on the same page. For a Member whose browser is signed in through an Invite, the page makes, lists and revokes the API Keys of their own Account only. A session that is expired or unknown gets "Open your invite link". Without a session the page acts as the Bootstrap Account on the machine itself only; through a proxy it answers "Open your invite link". It is switched on with `keyPage: true` in `infra/app.config.ts`, and only while `publish` is `"none"`: then it is reachable on loopback, and on your tailnet if you set up `tailscale serve` as below. It answers only on loopback and the `MINIPLAN_PUBLIC_BASE_URL` host, and refuses cross-site requests.

Or mint one with the Bootstrap Key from `.env`:

```sh
BOOTSTRAP=$(sed -nE 's/^(MINI|POST)PLAN_BOOTSTRAP_API_KEY=//p' .env)
curl -s -X POST http://127.0.0.1:4210/api/api-keys \
  -H "Authorization: Bearer $BOOTSTRAP" -H 'Content-Type: application/json' \
  -d '{"name":"my laptop"}'
```

The response has the new key in `token`. It is shown once. Then:

```sh
export POSTPLAN_API_URL=http://127.0.0.1:4210
export POSTPLAN_API_KEY='paste the token here'
npx -y postplan@0.0.6 whoami
npx -y postplan@0.0.6 check e2e/fixtures/plan.html
npx -y postplan@0.0.6 upload e2e/fixtures/plan.html
npx -y postplan@0.0.6 list
```

The Receipt's URL looks like `http://127.0.0.1:4210/d/<draft-id>` and only opens on this machine. To revoke a key, `POST /api/api-keys/<id>/revoke` with any key of the same Account.

`upload` records which Draft a path was published to, in one small file per API URL and path under `~/.postplan/drafts/`. It does not change your credentials. To leave `~/.postplan` alone entirely, run the CLI with `HOME=$(mktemp -d)`.

`pnpm e2e` does all of this and more with the real Postplan CLI and with ours, with `HOME` set to a temporary folder, and fails if `~/.postplan` or `~/.miniplan` changes while it runs. It prints one `pass` line per step.

## Stricter than Postplan

Two checks refuse an upload that `postplan@0.0.6` rules allow, so that one request cannot hold the server:

- **`too-complex`.** A small file can take the HTML parser minutes: tens of thousands of nested or unclosed tags, or one tag with tens of thousands of attributes. Parsing an upload has a work budget of 4 million steps plus 8 for each byte, shared by its Pages, and an upload that runs out is refused with "HTML takes too much work to check." A dense table, the heaviest ordinary Page tested, uses under half of it; `apps/server/test/html-policy.test.ts` holds both kinds. The What changed view uses the same budget and says "too large to compare".
- **Pages past the byte limit are not read.** An upload over its limit gets `too-large` as upstream gives it, without the other Issues of the Pages that fall past the limit.

## Added to Postplan's protocol

`POST /api/uploads` takes an optional `Idempotency-Key` header of up to 200 characters, for a first upload whose reply may get lost. The first upload with a key makes a Draft. Another one from the same Account with that key and no `draftId` finds that Draft: the same content gets the first reply again, and changed content becomes the next Version. Once the Draft is deleted, the key makes a new one. The Postplan CLI does not send the header, so its uploads work as they do upstream.

## Cloudflare deployment (bigplan)

miniplan can run either in the local kind cluster (`pnpm infra:up`) or on Cloudflare Workers + R2 + Hyperdrive + Neon Postgres (`pnpm cf:deploy`, defined in [infra/cloudflare.run.ts](infra/cloudflare.run.ts)):

- **Web sign-in (shoo.dev).** Set `MINIPLAN_SESSION_SECRET` (generated and stored in Alchemy state by `cf:deploy`) to turn on `/auth/sign-in`, `/auth/callback`, `/dashboard`, `/cli/auth`, and `/groups` with shoo.dev OAuth alongside Greatplan invite sessions. Without it, `/auth/sign-in` and `/auth/callback` answer 503 ("Web sign-in is not configured on this deployment"), and `MINIPLAN_KEY_PAGE=open` enables the local owner pages.
- **Slugs and wildcard draft subdomains.** Set `MINIPLAN_PUBLIC_BASE_URL=https://*.example.com` (or `MINIPLAN_CUSTOM_DOMAIN`, `MINIPLAN_CLOUDFLARE_ZONE_ID`, `MINIPLAN_WILDCARD_SUBDOMAINS=true` when running `pnpm cf:deploy`) to serve Drafts and custom `--slug` URLs at `<ref>.example.com` while keeping the dashboard, `/cli/auth`, and Groups apex-only. Accounts with the `custom-urls` flag can publish with `--slug <name>`.
- **Rate limits.** `POST /api/uploads` (IP and API key limits), `POST /api/check` (IP limit), and `POST /cli/auth/keys` (key-mint limit) enforce fixed-window rate limits matching `postplan@0.0.6`, configurable via `UPLOAD_IP_RATE_LIMIT_*`, `UPLOAD_RATE_LIMIT_*`, and `KEY_MINT_RATE_LIMIT_*`.
- **Favicons.** `/favicon.svg`, `/favicon.ico`, and `/favicon.png` are served on all hosts with `Cache-Control: public, max-age=86400`.

## Cloud counterparts

| Local (`infra/alchemy.run.ts`) | Cloudflare (`infra/cloudflare.run.ts`) |
| --- | --- |
| kind cluster `miniplan`, described in Alchemy | Cloudflare Workers (`apps/server/src/worker.ts`) |
| Postgres StatefulSet | Neon Postgres (`Neon.Project`) + Cloudflare Hyperdrive |
| Garage StatefulSet | Cloudflare R2 bucket (`DraftStorageR2`) |
| Secret copied from `.env` | Alchemy-managed Worker secrets (`secret_text`) |
| loopback node port, path URLs | `workers.dev` or custom domain + wildcard draft route |
| registry on `localhost:5030` | Rolldown Worker bundle uploaded by Alchemy |

The server is configured by variables alone (`DATABASE_URL` or `HYPERDRIVE`, `AWS_*` or `DRAFTS` R2 binding, `MINIPLAN_BOOTSTRAP_API_KEY`, `MINIPLAN_SESSION_SECRET`, `MINIPLAN_PUBLIC_BASE_URL`; the last three are still read under their old `POSTPLAN_` names) and reaches storage only through one Effect service, so each swap is a change of layer/values.

## License

miniplan ports behaviour from the MIT-licensed `postplan@0.0.6`. See [NOTICE.md](NOTICE.md).
