# Contributing to Flipbook Studio

## Develop

Studio needs Node.js 20 or newer.

```sh
npm install
npm run build      # Vite builds the UI, tsup builds the server
npm test           # Vitest
npm run e2e        # Playwright against fixtures/
npm run lint && npm run typecheck
```

### Checks before a push

`npm install` sets up a git hook with [Lefthook](https://lefthook.dev). The checks run on your computer, in two sizes:

| Command         | What it runs                                                                                    | When                                       |
| --------------- | ----------------------------------------------------------------------------------------------- | ------------------------------------------ |
| `npm run check` | Lint, types, and the tests that your changes can break, in Chromium. Also works before a commit | While you work. Every `git push` starts it |
| `npm run ci`    | Everything, with sound and drawing in Chromium, Firefox and WebKit. Commit first                | Before a merge into `main` and a release   |

- **Before the first time:** `npx playwright install`, and ffmpeg for video exports.
- **Before a merge:** GitHub cannot see whether `npm run ci` passed, so run it yourself.
- **After a failure:** run `npm run ci` again. On the same commit it repeats only what failed or did not run.
- **Nothing runs twice:** content that has passed is not checked again, and `npm run check` looks at what changed since then.
- **Your computer stays usable:** the checks use about half of it. `npm run ci -- --fast` uses all of it, and `-- --plan` only says what would run.
- **Which browser tests belong to which files** is in `scripts/affected.mjs`. A file without a rule runs all of them.
- **In an emergency:** `git push --no-verify`.

GitHub only runs the unit tests, one job for each module (`npm test -- --project songs`): with Node.js 22 for a pull request, and also 24 on `main`. Its computers have no graphics card, so the browser tests do not run there. A change of documents only starts no tests.

Run your build with `node bin/flipbook-studio.js ~/decks`, or run `npm link` once to get a `flipbook-studio` command you can use from any folder.

Studio depends on [`@flipbook-md/core`](https://github.com/FlipbookMD-HQ/flipbook-md-core) from npm. To develop both together, clone `flipbook-md-core` next to this repository and run `npm link ../flipbook-md-core`.

The HTTP API under `/api` is internal to Studio and is not a public, stable API.

## Review checklist for AI features

- Every AI button is rendered through `<AiAction>` (`src/ui/ai.tsx`), so it is disabled, with a link to Settings, until a model is set up.
- Every AI edit is a proposal shown in `<ProposalReview>` (`src/ui/screens/ProposalReview.tsx`); nothing is written until an op is accepted. Only generate-deck writes directly (into a new deck).
- Model output is data: it goes through a zod schema in `structuredCall` (`src/server/ai/structured.ts`), never into code, and slide IDs in ops are refused when they look like paths.
- Prompts and replies are logged only with `FLIPBOOK_DEBUG=ai`.
- Tests use `FakeProvider` or the HTTP stub in `test/support/` (never a real model). Tests tagged for a real model live in `test/real-llm/` and run in the nightly workflow only.
- An API key never appears in a response, a log line or an error message.

## Releasing

1. Set the version in `package.json` (`npm version 0.2.0 --no-git-tag-version`), commit, run `npm run ci`, merge it into `main`, and wait for the unit tests on GitHub.
2. Tag that commit and push the tag: `git tag v0.2.0 && git push origin v0.2.0`.
3. The **Release** workflow checks the tag matches `package.json`, runs lint, types and unit tests, packs Studio, installs the tarball and starts it once, then creates the GitHub Release with `flipbook-studio.tgz`, its SHA-256 checksum and generated notes. A version with a `-` (such as `0.2.0-beta.1`) becomes a prerelease, which the `latest` download link skips.

Studio is released only on GitHub, never on npm. `package.json` is `private: true`, so `npm publish` refuses it.
