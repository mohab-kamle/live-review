# Live Review

Work the comments reviewers pin on your running app, without leaving the agent.

A live-review session puts a small proxy in front of your dev server and gives a reviewer a link.
They pin comments on elements of the page, and you approve the ones you want. This plugin gives
Claude the loop that turns those approved comments into code changes: list them, mark one working,
make the scoped edit, mark it done or skipped with a note. Hot reload shows the result to everyone
within seconds.

## Install

```
/plugin install live-review --marketplace mohab-kamle/live-review
```

That is the whole install on Claude Code 2.1.275 or later: it adds the marketplace and installs the
plugin. From a terminal, the same thing in two steps:

```bash
claude plugin marketplace add mohab-kamle/live-review
claude plugin install live-review@live-review
```

## Use it

1. Start a session in your project: `npx live-review@0.4.1` (Node 18.17 or later).
2. Share the reviewer link it prints and approve comments on the host link.
3. Ask Claude to work the review, or run `/live-review:review`.

Claude runs the `live-review` command line in your project root: `comments list --status approved
--json`, `comments working`, `comments done`, `comments skip`, `comments wait-go`, and `watch`.

## What it runs, sends and fetches

- The plugin is Markdown only: one skill and one command. It has no hooks, no MCP server and no code
  of its own.
- Those commands run the `live-review` package from npm through `npx`, pinned to `0.4.1`, so
  `registry.npmjs.org` is the only host it fetches from. If your project already has live-review
  installed, `npx` uses that copy instead of downloading one.
- Everything else stays on your machine: comments are read from and written to
  `.live-review/comments.json` in your project, which the session you started maintains. Nothing is
  sent anywhere else.

## Licence

MIT. The plugin is part of the [live-review](https://github.com/mohab-kamle/live-review) project.
