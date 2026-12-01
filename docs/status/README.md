# Status page

One page that every story links to: where miniplan v1 stands, the goal, the
schedule, and the publishing process before and after.

- Published at https://61xmf7ey4te0.postplan.dev (Postplan draft `61xmf7ey4te0`).
- Linked from the top of the PRD and of every slice issue. A new issue gets the same line.

## Updating it

Update the page whenever a slice merges or a story changes state.

1. Edit the data at the top of `gen.py`: `AS_OF`, the `STORIES` states, `GANTT_KIND`
   (which bar is built, which is next), and `WAVES` and `WAVE_NOTE` when a wave changes.
   Then update the kanban columns in `kanban()`, the headline and the notes in `main()`.
2. Rebuild. The generator reads the page template from the `arc-html-response` skill:

   ```sh
   python3 docs/status/gen.py ~/.claude/skills/arc-html-response/template.html docs/status/index.html
   ```

3. Check it:

   ```sh
   bash ~/.claude/skills/arc-html-response/scripts/lint.sh docs/status/index.html
   node ~/.claude/skills/arc-design/scripts/check-tokens.mjs docs/status/index.html
   ```

4. Publish to the same draft, so the link in the issues keeps working:

   ```sh
   cd ~ && npx -y postplan@0.0.6 check <repo>/docs/status/index.html
   cd ~ && npx -y postplan@0.0.6 upload <repo>/docs/status/index.html --draft 61xmf7ey4te0 --json
   ```

   This is the real Postplan, not miniplan, so it uses the real `~/.postplan` credentials.
   That is the one exception to the temporary-`HOME` rule, which covers tests and scripts
   that talk to miniplan.

## Rules for the page

- Static HTML and CSS only: no script, no forms, no external files.
- Only facts from the issues, the pull requests and the plan. An unknown value is written as unknown.
- The schedule is an estimate from the size labels (S 1 day, M 2, L 4). It has no calendar dates until someone sets them.
- Nothing private: the page is readable by anyone with the link.
