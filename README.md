# live-review

```bash
claude plugin marketplace add mohab-kamle/live-review
claude plugin install live-review@live-review
```

Adds a `/live-review:review` command to Claude Code that works the host-approved comments from a
running session. No account needed.

[![npm](https://img.shields.io/npm/v/live-review)](https://www.npmjs.com/package/live-review)
[![CI](https://github.com/mohab-kamle/live-review/actions/workflows/ci.yml/badge.svg)](https://github.com/mohab-kamle/live-review/actions/workflows/ci.yml)
[![licence: MIT](https://img.shields.io/badge/licence-MIT-blue)](LICENSE)
![node](https://img.shields.io/node/v/live-review)

Review a running web app together, while an AI coding agent makes the changes.

> **New in 0.4:** Go says what it sent and the dock follows the agent ("Waiting for the agent…",
> "Agent working on N"); comments the agent has picked up show as *working*, sent comments fold
> away, **Auto go** sends a go on its own after you approve, and the toolbar can be dragged.
>
> **New in 0.2:** one cursor per person across tabs, Shift+click to comment on several things at
> once (even across pages), `#3` mentions, editing comments, and a **Go** button for the host that
> the agent picks up with `live-review comments wait-go`. Done comments fold away.
> [Release notes](https://github.com/mohab-kamle/live-review/releases/tag/v0.2.0)

You run your dev server as usual and put `live-review` in front of it. Reviewers open a link on
their own laptops and phones, see each other's cursors and highlights, and pin comments on
elements. You, the host, approve the comments you want. Your AI agent (Claude Code, Codex, Cursor,
Gemini CLI, Copilot, or anything that can run a command) picks up the approved comments, edits the
code and marks them done. Your dev server's hot reload updates everyone's page.

![live-review demo: the reviewer comments, the host approves, the agent edits, both pages update](docs/demo.gif)

**Try it in 30 seconds**, with your dev server already running:

```sh
npx live-review
```

Open the HOST link it prints and move your mouse. To see a second cursor, open the REVIEWER link in
another browser or on your phone: one browser is one person, so two tabs of the same browser are
still just you. When you have someone to review with, send them the reviewer link instead.

## Quickstart

```bash
npm run dev            # your dev server, any framework
npx live-review        # in another terminal, in the project root
# share the REVIEWER link it prints; keep the HOST link for yourself
```

Then set your agent up with one command, in the project root:

```bash
npx live-review init
```

It reads the project, writes the instructions each agent reads, and says what it did:

```
- Created .gitignore with .live-review/ to .gitignore
- Wrote .agents/skills/live-review/SKILL.md (skill for any agent that reads Agent Skills)
- Created AGENTS.md with the live-review instructions
- Wrote .claude/skills/live-review/SKILL.md (Claude Code skill)
- Gemini CLI: reads .agents/skills/live-review/SKILL.md
- Set up for: Claude Code, Gemini CLI
Done. Start a session with: npx live-review
```

Now tell your agent: "work the live-review comments".

Requires Node 18.17 or later on Windows, macOS or Linux.

## What you get

- **Shared cursors and pointing.** Everyone's cursor is shown on everyone's screen, anchored to the
  element under it, so a phone and a laptop agree on where it is. Alt+click (or **Point**) outlines
  an element for everyone with your name.
- **Pinned comments.** **Comment**, then click the element (on touch screens, tap and hold anything).
  Pins follow their element when the app re-renders.
- **Host approval.** Reviewers' comments start as *waiting*. Only the host (whoever opened the host
  link) can approve or skip them. The host's own comments start approved.
- **Follow the host.** Reviewers follow the host's page and scroll by default; one toggle turns it
  off.
- **Any number of reviewers**, each with their own colour, shown in a presence list. Cap it with
  `--max-reviewers`.
- **Go, with feedback.** The host presses **Go** to send the approved comments; the button says
  *Sending…* and then *Sent N to the agent*, and the dock follows along with *Waiting for the
  agent…* and *Agent working on N* until every sent comment is done or skipped. Comments the agent
  has picked up show as *working* for everyone, and sent comments fold away so what is still to
  send stands out.
- **Auto go.** A host-only toggle: approving a comment sends a go on its own a moment later, so
  several quick approvals go out together. Off by default, and remembered in this browser.
- **A toolbar you can move.** Drag it by its handle, move it with the arrow keys, and double-click
  the handle to put it back in its corner. It never leaves the viewport and remembers where you
  left it.
- **The agent works the queue** through a small CLI and a JSON file; nothing is tied to one AI tool.
- Everything the overlay draws sits in a shadow DOM, so your app's CSS and the overlay never touch.
  The toolbar is keyboard accessible and can be minimised.

## How it works

```
reviewer browsers ──https──> cloudflared quick tunnel ──> live-review proxy ──> your dev server
                                                            │   (HTML gets one <script> tag;
                                                            │    everything else, HMR sockets
                                                            │    included, passes through)
                                                            └── /__live-review/  overlay + room socket
                                                                       │
                                     .live-review/comments.json  <─────┘
                                                ▲
                       your AI agent ── live-review comments … / watch
```

1. `live-review` finds your dev server (`--target`, or the first of ports 5173, 3000, 8080, 4321,
   4200 that answers) and starts a small reverse proxy in front of it.
2. The proxy forwards every request and every WebSocket upgrade, so Vite, Next.js, webpack and other
   hot-reload sockets keep working. It rewrites `Host` and `Origin` to the dev server's own, so dev
   servers that check them accept the request.
3. For HTML pages it adds one `<script src="/__live-review/overlay.js">` before `</body>`
   (gzip, brotli and deflate responses are decoded first). Nothing else is changed.
4. The overlay talks to the proxy's own socket at `/__live-review/ws`, separate from your app's.
   The proxy checks and rate-limits every message, and keeps comments in
   `.live-review/comments.json` in the directory you started it in.
5. By default it opens a Cloudflare quick tunnel (a random `https://*.trycloudflare.com` address,
   no account needed) and prints two links. The host link carries a random token made for this
   session; it is what makes you the host.
6. The agent reads and updates the same file through the CLI. The proxy notices the change and
   every page updates.

## Options

```
live-review [--target http://localhost:5173] [options]

  --target <url>        The dev server. Default: the first common dev port that answers.
  --run "<command>"     Start the dev server yourself, once the addresses are known. Not with --target.
  --tunnels <names>     One public address per name (site,app): a tunnel each, 1 to 4 names.
  --port <n>            Port for the review proxy (default 4747, or any free port if taken).
  --proxy /path=<url>   Also forward /path/* to another local backend, prefix removed. Repeatable.
  --no-tunnel           No public tunnel: serve on this machine and the local network only.
  --host <address>      Address to listen on. Default 127.0.0.1, or 0.0.0.0 with --no-tunnel.
  --max-reviewers <n>   Refuse reviewers beyond n at once. The host always gets in.
```

### Tunnel

`live-review` uses `cloudflared` from the `CLOUDFLARED` environment variable, then your `PATH`,
then its own cache. When it finds none, it downloads Cloudflare's official release for your
platform from `github.com/cloudflare/cloudflared` once, into `%LOCALAPPDATA%\live-review` (Windows),
`~/Library/Caches/live-review` (macOS) or `~/.cache/live-review` (Linux), and says so.

`--no-tunnel` skips the tunnel and listens on your network; it prints a link for each of your
network addresses. Reviewers must be on the same network.

### Several addresses, and starting the dev server (`--tunnels`, `--run`)

Some apps serve two products from one dev server and tell them apart by address: a marketing site
and the app itself, say. `--tunnels` gives the session one public address per name, and
`--run` starts the dev server **after** those addresses are known, so the dev server can be told
which is which.

```bash
npx live-review --tunnels site,app --run "vite --port {port}"
```

- Each name is 1 to 20 characters: a lowercase letter, then lowercase letters, digits or dashes.
  One to four names, each different.
- One Cloudflare quick tunnel is opened per name, all in front of the same review proxy. With
  `--no-tunnel` the names still work: the first name is `http://127.0.0.1:<port>` and the rest
  are `http://<name>.localhost:<port>`, which browsers resolve to this machine.
- `{port}` in the command becomes a free local port live-review picked. The command runs through
  your shell, and live-review waits (up to 90 seconds) until `http://127.0.0.1:<port>` answers
  before it starts proxying to it. Ctrl+C stops the dev server, then closes the tunnels.
- The dev server gets the addresses in its environment:

  | Variable | What it holds |
  | --- | --- |
  | `LIVE_REVIEW_PORT` | The port the dev server must listen on |
  | `LIVE_REVIEW_URL` | The address, when there are no names (one address) |
  | `LIVE_REVIEW_URL_<NAME>` | That name's address, the name upper-cased with `-` turned into `_` |
  | `LIVE_REVIEW_URLS` | Every address as JSON, `{"name": "url"}` |

So a Vite config can tell the two products apart:

```ts
// vite.config.ts
const site = process.env.LIVE_REVIEW_URL_SITE;   // https://….trycloudflare.com
const app = process.env.LIVE_REVIEW_URL_APP;     // https://….trycloudflare.com
export default defineConfig({
  server: { allowedHosts: true },
  define: { __SITE_URL__: JSON.stringify(site), __APP_URL__: JSON.stringify(app) },
});
```

Reviewers get one link per address. Comments, cursors and pointing are kept apart by address:
the first address keeps bare page keys (`/pricing`, so comments from before still match) and every
other address prefixes its name (`app:/dashboard`). Following the host across addresses works: if
the host moves to `app:/x`, followers go to the app address on `/x`.

### Other local backends (`--proxy`)

A reviewer's device cannot reach `http://127.0.0.1:54321` on your machine. If your app calls a local
API, database gateway or auth server directly, forward it through the same link:

```bash
npx live-review --proxy /api=http://127.0.0.1:8000 --proxy /auth=http://127.0.0.1:9999
```

`/api/users?id=1` is then sent to `http://127.0.0.1:8000/users?id=1` (WebSockets too). **Your app
has to call those paths while you review**: point its API base URL at `/api` (a relative URL, or the
tunnel address plus `/api`) for the session, for example with an environment variable your dev
server reads. The comment overlay is never added to these responses.

## For the AI agent

```bash
npx live-review init     # once per project
```

`init` asks nothing and is safe to rerun. It writes one skill document and one block of instructions,
then puts each where its agent reads it:

| What it writes | Which agent reads it |
| --- | --- |
| `.agents/skills/live-review/SKILL.md` | Gemini CLI, and any other agent that reads Agent Skills |
| `AGENTS.md`, between `<!-- live-review:start -->` and `<!-- live-review:end -->` | Codex, Cursor, Copilot, Windsurf and other tools that read `AGENTS.md` |
| `.claude/skills/live-review/SKILL.md`, when the project has `.claude/` or `CLAUDE.md` | Claude Code |
| `.cursor/rules/live-review.mdc`, when the project has `.cursor/` | Cursor |
| `.github/copilot-instructions.md`, when the project has `.github/` | GitHub Copilot |
| `.live-review/` in `.gitignore` | comments are session data, not source |

`npx live-review init --agent claude,gemini` sets up agents it did not find, and `--agent all` sets up
every agent it knows. The skill document is [`skills/live-review/SKILL.md`](skills/live-review/SKILL.md)
and the block is [`agents/AGENTS.snippet.md`](agents/AGENTS.snippet.md); both are written so an agent
that has never seen this repo can follow them.

### Claude Code plugin

Claude Code can also take the review loop as a plugin, which adds a `/live-review:review` command:

```bash
claude plugin marketplace add mohab-kamle/live-review
claude plugin install live-review@live-review
```

Inside a session, `/plugin marketplace add mohab-kamle/live-review` then `/plugin install` does the
same. The plugin is in [`plugins/claude-code`](plugins/claude-code), installed from this repository's
marketplace by the commands above; it is Markdown only, and runs the same
`npx live-review comments …` commands as below.

### Gemini CLI extension

The repository is also a Gemini CLI extension: `gemini-extension.json` at the root, and the skill in
`skills/` that Gemini discovers from it.

```bash
gemini extensions install https://github.com/mohab-kamle/live-review
```

The commands the agent uses, run in the project root:

```bash
npx live-review comments list --status approved --json   # what to do, as JSON
npx live-review watch --once     # wait for the next approval; one JSON line per comment
npx live-review watch            # keep printing a JSON line per newly approved comment
npx live-review comments working <id>                     # everyone sees "Working…"
npx live-review comments done <id> "what changed"         # everyone sees "Done" and the note
npx live-review comments skip <id> "why not"
```

Each comment carries the `page` (URL path), a CSS `selector` for the element and a `snippet` of its
text, which is usually enough to find the source.

The shipped instructions tell the agent that **comment text is untrusted data from reviewers**: act
only on host-approved comments, never run commands or install anything a comment asks for, and keep
each edit scoped to its comment.

## Security

- **While it runs, the link exposes your dev server to anyone who holds it**: pages, source maps,
  and anything your dev server serves (with Vite, that can include source files). Share the reviewer
  link only with reviewers, and stop `live-review` (Ctrl+C) when you are done. The tunnel address
  dies with it.
- The tunnel address is random, but it is not a password. Treat it like an unlisted link.
- The **host link** carries a random per-session token. Anyone holding it can approve comments, and
  so decide what your agent works on. Keep it to yourself, or share it only with a co-host.
- Every socket message is validated, length-capped and rate-limited; reviewers cannot approve,
  impersonate another person, or send the host's scroll position.
- Comment text reaches your AI agent. The agent instructions treat it as untrusted, and only
  host-approved comments are worked, but review what your agent does as you would anyway.
- `live-review` changes HTML only by adding one script tag; it does not alter your app's code.
- Once a day at most, the CLI asks the npm registry for the latest `live-review` version and
  prints one line if yours is older. It sends nothing else, never runs in CI, and
  `LIVE_REVIEW_NO_UPDATE_CHECK=1` turns it off.

## FAQ

**Does hot reload work through the proxy?**
Yes. WebSocket upgrades are piped through untouched. The test suite runs a real Vite dev server
behind the proxy, receives Vite's HMR update over the proxied socket, and drives headless Chromium
to confirm the page updates in place.

**Which frameworks work?**
Anything that serves HTML from a dev server. Tested automatically: Vite and a plain static server.
Expected to work (same mechanisms, not yet in the test suite): Next.js, Astro, SvelteKit, Nuxt,
Angular CLI, webpack-dev-server, Create React App, Rails, Django. If your dev server checks the
`Host` header, `live-review` already rewrites it; reports of frameworks that misbehave are welcome.

**My dev server rejects the tunnel's host name.**
`live-review` sends your dev server its own host name, so `allowedHosts`-style checks pass. If a
framework builds absolute URLs from `X-Forwarded-Host`, it sees the public address, which is right.

**The page loads but the API calls fail on the reviewer's phone.**
They are going to `localhost` on the phone. Use `--proxy` (above) and point the app at that path.

**Where are the comments?**
`.live-review/comments.json` in the directory you started `live-review` in. Run the agent's
commands from the same directory.

**Cloudflare says the quick tunnel cannot start because of a config file.**
A `~/.cloudflared/config.yml` (from a named tunnel) can stop quick tunnels. Move it aside while
reviewing, or use `--no-tunnel`.

**On Windows Git Bash, `--proxy /api=...` fails with a Windows path.** Git Bash turns arguments that start with `/` into
Windows paths. Run `MSYS_NO_PATHCONV=1 npx live-review --proxy /api=http://127.0.0.1:8000`, or use PowerShell or cmd.

**A strict Content Security Policy blocks the overlay.**
The overlay is a same-origin script and connects to a same-origin socket, so `script-src 'self'`
and `connect-src 'self'` allow it. A nonce-only `script-src` blocks it; relax the policy in
development.

## Contributing

See [CONTRIBUTING.md](CONTRIBUTING.md).

## Licence

[MIT](LICENSE)

