# Contributing

Thanks for helping. Issues and pull requests are welcome.

## Set up

```bash
npm install
npm run check      # lint, typecheck, build, tests
```

`npm test` builds `dist/` first, because the CLI and end-to-end tests run the built command. The
headless-browser test runs when a Chromium for `playwright-core` is installed
(`npx playwright-core install chromium-headless-shell`) and is skipped otherwise.

## Layout

- `src/server/`: the proxy, HTML injection, room, comment store, tunnel and session.
- `src/overlay/`: the browser overlay, bundled into `dist/overlay.js`.
- `src/shared/`: the message protocol and the selector builder, used by both.
- `src/cli/`: the `live-review` command.
- `skills/` and `agents/`: the agent instructions `live-review init` installs.
- `test/`: Vitest tests.

## Rules of thumb

- Keep runtime dependencies tiny. Today there is one (`ws`).
- Anything a browser sends is untrusted: validate it in `src/server/parse-message.ts`.
- The overlay must never break the page it sits on: keep its work inside `guard()` and its UI
  inside the shadow root.
- Add a test with every behaviour change; for a bug fix, a test that fails without the fix.
- Run `npm run format` before committing.
