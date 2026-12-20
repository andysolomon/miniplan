---
name: formal-miniplan
description: Checks miniplan's formal claims against the real code. Today one claim, with property tests on generated Drafts, that What changed shows every word a Draft lost or gained, in its place, and calls a Draft the same when only its markup changed. Use after a change to apps/server/src/domain/changes.ts or the parser under it, when a claim is stale, or before promising Readers that What changed misses nothing.
---

# Formal claims of miniplan

Run from the repository root. pnpm needs Node 24 or later, and its own version, 12.9.1. No other tool is needed.

```bash
pnpm install
F=.agents/skills/formal-miniplan/scripts/formal.mjs
node $F verify           # every claim, its breaks included: about four minutes
```

| Claim | Promise | Checked with |
|---|---|---|
| `what-changed-shows-every-change` | When a Reader opens What changed between two Versions, every word the Draft lost or gained is shown, in its place, and a Draft whose words did not change is called the same. | Property tests with fast-check on the real `compareVersions`: seven properties, 2,000 generated pairs of Versions each, seed 7 |

`node $F show` prints what each claim assumes and leaves out, and its known findings. Read that before you repeat a promise to anyone. This claim is a property test, so it has no chart: "no failure in 2,000 generated cases" is the most it can say, never "proved".

The properties live in the server's own suite, `apps/server/test/changes-properties.test.ts`, so `pnpm check` runs them too, with 150 cases each. To run more or on another seed:

```bash
cd apps/server
FC_RUNS=10000 FC_SEED=21 node_modules/.bin/vitest run test/changes-properties.test.ts
FC_STATS=1 FC_RUNS=2000 node_modules/.bin/vitest run test/changes-properties.test.ts --silent=false   # what the generated cases look like to the code
```

## Findings

None today. Two were found and fixed on 2026-12-20: a removed paragraph was placed under a "heading" that had become a paragraph, and renaming the title while its old words stayed on the Page hid the tab's change. Both came from `pairBlocks` pairing a heading with a paragraph. Each now has a break that brings it back and a fixed example in the test.

A property the code breaks is recorded in two places that must agree: `knownFindingsThatFailUntilFixed` in the test, and `findings` in `claim.json`. `verify` then reports it as `FINDING` and exits 0. Its test passes while the property fails, and fails once the code is fixed, until both lines are removed.

## After a change

```bash
node $F check                                    # needs no tools: which claims the change made stale
node $F verify what-changed-shows-every-change
```

- `FAIL` with `differ`: the code no longer keeps a property. The output names the property, the case number and the shrunk pair of Versions as HTML. Replay it in a plain test. Then decide whether the generator, the check or the code is wrong. Never filter the case out of the generator.
- `STALE`: read the diff it names. Update the test or the claim if they no longer describe the code, run `verify`, then `node $F sync what-changed-shows-every-change`. Sync only what you confirmed.

A break's `find` text must be in the code once. When the code around it changes, write the break again so that it makes the same mistake.

## Limits

The pages are small, so the work limits, the 4 MiB cut and the 300-change cut are not reached: `changes.test.ts` checks those with examples. `changesBetween`, which loads the Pages from Postgres and the object store, is not run. Words glued across inline tags, punctuation-only edits and headings that become paragraphs with the same words are not checked.
