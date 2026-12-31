# miniplan

The command-line client for [miniplan](https://github.com/andysolomon/miniplan), a server that publishes static HTML drafts from agents and serves them back unchanged.

```sh
npx miniplan upload ./plan.html
```

It needs Node 22 or newer and has no dependencies.

## Log in

Open your server's `/cli/auth` page, generate a key, and paste it into:

```sh
npx miniplan auth login --api-url https://your-miniplan.example
```

The key and the address are saved in `~/.miniplan` (the key with mode 600), so later commands need neither. `MINIPLAN_API_URL` and `MINIPLAN_API_KEY` override them, and `--api-url` overrides both. Without any of them the address is `http://127.0.0.1:4210`, a miniplan in a local kind cluster.

## Commands

| Command | What it does |
| --- | --- |
| `auth login` | Paste a key from `<server>/cli/auth` and save it |
| `auth set <key>` | Save a key. It lands in your shell history; prefer `auth login` or `MINIPLAN_API_KEY` |
| `auth logout` | Remove the saved key |
| `whoami` | Show the Account and key in use |
| `check [path]` | Validate a page or folder against the server's HTML Policy without publishing |
| `publish <path>` | Upload a page and share it with a Group in one step. Run it again for a new Version |
| `upload <path>` | Upload a page, or a folder of `.html` pages with an `index.html` |
| `list` | List your Drafts, favorites first |
| `favorite <draft>`, `unfavorite <draft>` | Pin a Draft to the top of the list, or unpin it |
| `download <draft>` | Save a Draft's HTML to a new file, to edit and upload again |
| `delete <draft>` | Delete a Draft; its URL stops serving |
| `disable <draft>` | Stop serving a Draft but keep it in the list |
| `groups` | List the Groups your Account is in |
| `share <draft> --group <name>` | List a Draft in a Group. Add `--note <text>` to say one line about it |
| `unshare <draft> --group <name>` | Take a Draft out of a Group |

`<draft>` is a Draft id, a Draft URL, or a custom URL name. Every command but `auth logout` takes `--api-url`, and every command but `auth` takes `--json`. `check`, `publish` and `upload` take `--slug <name>`; `publish` and `upload` take `--draft <draft>`, `--new` and `--description <text>`; `disable` takes `--reason <text>`.

## Publish and share in one step

```sh
npx miniplan publish plan.md --group "Checkout" --note "From Maya: agree the retry count by Fri 15 Jan"
```

`publish` checks the Group and the note, uploads the page, and shares it. If the page, the Group or the note is wrong, nothing is published and it says why. Without `--group` it only uploads. With one, it also records the file, its Draft id and its address in `drafts.txt` beside the file. Commit that file with the page: `publish` updates the Draft it names, so another person or machine does not make a second one.

If the upload worked and the share did not, run the same command again.

## Markdown

`publish`, `upload` and `check` take a `.md` file and send it as an HTML page with a plain, phone-friendly style. The first `#` heading is its title. Headings, lists, tasks, tables, quotes, code, links and images from the web work. HTML inside the file is shown as text, except `<br>`. A link to a local file becomes plain text, with a warning, and an image that is not on the web is refused. For a layout, chart or diagram of your own, publish an `.html` file. Folders are still `.html` only.

## Groups

`--group` takes a Group's name in any case, or the last part of its page's address. You can share your own Drafts with Groups you are in. Sharing a Draft again changes its note when you pass `--note`, and `--note ""` removes it; a note has at most 200 characters. Sharing does not change who can open a Draft: anyone with its link still can.

Uploading the same path again updates the same Draft: the CLI remembers which Draft each path went to, per server, in `~/.miniplan/drafts/`. Identical content keeps the current Version; changed content makes a new one.

If the reply to a first upload never arrives, because you stopped the command or the connection dropped, run the same command again. The CLI saves a key for the path before it sends the page and sends it in an `Idempotency-Key` header, so the server gives you the Draft it already made. If you edited the page in between, that Draft gets the edit as its next Version. `--new` does not use the key: it always makes a new Draft.

## Postplan

miniplan's server speaks the protocol of [`postplan@0.0.6`](https://www.npmjs.com/package/postplan), and this CLI is ported from Postplan's MIT-licensed CLI. See [NOTICE.md](NOTICE.md). It keeps its own state, so it never reads or changes `~/.postplan`.
