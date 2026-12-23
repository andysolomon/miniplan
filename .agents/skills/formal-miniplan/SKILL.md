---
name: formal-miniplan
description: Checks miniplan's formal claims against the real code. Two claims. What changed shows every word a Draft lost or gained, checked with property tests on generated Drafts. Uploads to one Draft at the same time each land as the next Version, checked with a TLA+ model whose every step is replayed on the real storeUpload in Postgres. Use after a change to apps/server/src/domain/changes.ts, uploads.ts, deleteDraft, the parser or the schema, when a claim is stale, or before promising anyone that What changed misses nothing or that parallel uploads are safe.
---

# Formal claims of miniplan

Run from the repository root. pnpm needs Node 24 or later, and its own version, 12.9.1. The TLA+ claim needs Java and TLC, which `setup` fetches into `~/.cache/arc-formal`, and a Postgres for its bridge.

```bash
pnpm install
F=.agents/skills/formal-miniplan/scripts/formal.mjs
node $F setup tla
export TEST_DATABASE_URL=$(./scripts/test-db.sh)
node $F verify           # every claim, its breaks included: about ten minutes
./scripts/test-db.sh stop
```

| Claim | Promise | Checked with |
|---|---|---|
| `what-changed-shows-every-change` | When a Reader opens What changed between two Versions, every word the Draft lost or gained is shown, in its place, and a Draft whose words did not change is called the same. | Property tests with fast-check on the real `compareVersions`: seven properties, 2,000 generated pairs of Versions each, seed 7 |
| `uploads-land-in-order` | Uploads to one Draft at the same time each land as the next Version, the Draft shows the newest, the reply names the Version that holds your Page, and an upload is never refused or failed only because another upload or a delete ran at the same time. | TLA+ (TLC) on two uploads and one delete, every request shape: 5,085 states. The bridge replays every step, or its twin with the uploads swapped, on the real `storeUpload` and `deleteDraft` in Postgres, one gated SQL statement at a time, and checks each kind of lock wait |

`node $F show` prints what each claim assumes and leaves out, and its known findings. Read that before you repeat a promise to anyone. "No failure in 2,000 generated cases" and "holds in all 5,085 states, with two uploads and one delete" are the most these can say, never "proved".

The What changed properties live in the server's own suite, `apps/server/test/changes-properties.test.ts`, so `pnpm check` runs them too, with 150 cases each. To run more or on another seed:

```bash
cd apps/server
FC_RUNS=10000 FC_SEED=21 node_modules/.bin/vitest run test/changes-properties.test.ts
FC_STATS=1 FC_RUNS=2000 node_modules/.bin/vitest run test/changes-properties.test.ts --silent=false   # what the generated cases look like to the code
```

`node $F chart uploads-land-in-order` draws the upload claim as Mermaid: one upload's life beside the other upload and the delete, and the Draft's row lock. The upload bridge makes its own databases under `TEST_DATABASE_URL`, four at once (`WORKERS`), and drops them when it ends.

## Findings

None today, in either claim.

`uploads-land-in-order`: one was found and fixed on 2026-12-21. Two uploads that named the same new custom URL at the same time both found no Draft and both inserted one, and the second was refused with 409 "That custom URL was just taken. Pick another.", though the URL was now the same account's own Draft. `storeUpload` now runs its transaction again from the lookup when `drafts_slug_idx` refuses the slug, up to three times. Two breaks bring the bug back, and `uploads.test.ts` races two uploads over HTTP.

`what-changed-shows-every-change`: two were found and fixed on 2026-12-20: a removed paragraph was placed under a "heading" that had become a paragraph, and renaming the title while its old words stayed on the Page hid the tab's change. Both came from `pairBlocks` pairing a heading with a paragraph. Each now has a break that brings it back and a fixed example in the test. A property this claim's code breaks is recorded in two places that must agree: `knownFindingsThatFailUntilFixed` in the test, and `findings` in `claim.json`.

## After a change

```bash
node $F check                                    # needs no tools: which claims the change made stale
node $F verify <claim>
```

- `FAIL` with `differ` on `what-changed-shows-every-change`: the code no longer keeps a property. The output names the property, the case number and the shrunk pair of Versions as HTML. Replay it in a plain test. Then decide whether the generator, the check or the code is wrong. Never filter the case out of the generator.
- `FAIL` with `differ` on `uploads-land-in-order`: the real code did something the model does not at one step. The output names the step, the upload that took it, and the state before it as the code's committed rows and each upload's next statement. "the model has u1 wait" means a statement went ahead where the model has it wait for a row lock or a key. A new SQL statement in `storeUpload` shows as `unexpected:`: model it as a step, or add it to `statementKinds` in the bridge as one that nothing else reads.
- `STALE`: read the diff it names. Update the model, test or claim if they no longer describe the code, run `verify`, then `node $F sync <claim>`. Sync only what you confirmed.

A break's `find` text must be in the code once. When the code around it changes, write the break again so that it makes the same mistake.

## Limits

What changed: the pages are small, so the work limits, the 4 MiB cut and the 300-change cut are not reached: `changes.test.ts` checks those with examples. `changesBetween`, which loads the Pages from Postgres and the object store, is not run. Words glued across inline tags, punctuation-only edits and headings that become paragraphs with the same words are not checked.

Uploads: two uploads and one delete, one account, one Draft and one custom URL at the start. Disabling, favouriting and group sharing, the HTTP handler's checks, the `Idempotency-Key` of a first upload, an update sent again after a lost reply, and objects left in the store by an upload that was refused or started again are not covered. Nor is the end of the three retries, which two uploads never reach.
