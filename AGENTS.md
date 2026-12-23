# miniplan

A draft service that speaks the wire protocol of `postplan@0.0.6`, written in TypeScript and Effect v4, running in a local kind cluster. `README.md` has setup and commands.

- Greatplan (Groups, sharing, read marks, the Reader) is `apps/server/src/greatplan`. It may import miniplan's code; miniplan never imports it, and a repo rule checks that. Code that is useful to one person with no Group goes on miniplan's side.
- `pnpm check` is the gate: repo rules, typecheck and every test, on a throwaway Postgres. Run it before you call work done.
- Never run the `postplan` or `miniplan` CLI with your real `HOME`: both save credentials there. Use `HOME=$(mktemp -d)` and pass the API URL and key as `POSTPLAN_*` or `MINIPLAN_*` variables.
- Upstream is the spec: run `pnpm upstream` and read `.upstream/package/src/` before porting a feature; upstream wins for anything the CLI can observe, except that settings and messages say miniplan.
