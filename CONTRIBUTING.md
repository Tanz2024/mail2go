# Contributing

Thank you for helping. For anything larger than a small fix, please open an issue first so we can agree on the approach.

New here? Look for issues labelled `good first issue`. Issues labelled `help wanted` are larger or need knowledge we lack. Say in the issue that you are taking it.

## Set-up

You need Node.js 24. The database tests need PostgreSQL 18.

```bash
npm ci
npm run api:build && npm run api:start     # API with made-up data (SQLite) on port 4000
npm run dev                                # in a second terminal: http://localhost:3000
```

Sign in as `rahman@campus.example` with the password `UniMail-Test-2026!`. This password works in development only.

## Tests

```bash
npm run check                              # types, lint, unit tests, build
npm run test:e2e                           # browser tests of the demonstration
npm run test:e2e:api                       # browser tests with the API
npm run test:postgres                      # PostgreSQL tests
```

Run `npx playwright install chromium` once before the browser tests. The PostgreSQL tests create and drop databases named `unimail_…_test_…` on a server on this computer; set `PGHOST` and `PGPORT` to choose it.

Tests cannot reach the internet: connections to other computers are blocked. Please keep it that way, and use made-up people with addresses such as `name@example.org`.

## Guidelines

- Rules belong in the API or `frontend/src/lib/domain/`, never only in the browser.
- New setting? Add it to `backend/src/settings.ts` and run `npm run docs:env`.
- New or updated package? Run `npm run docs:notices`. Its licence must allow redistribution.
- Database change? Add a new numbered migration. Never edit an existing one.
- Say in the pull request which code is not yours, where it comes from and its licence. This includes long passages from an AI tool. You are responsible for what you submit.
- Write interface text in English and Malay (administration pages: English only), for a university: `terms()` swaps the words for other organisations.
- Never commit real names, addresses, label photos or secrets, in tests or screenshots either.

Next.js in this project is newer than most guides. Check `node_modules/next/dist/docs/` before relying on memory.

By contributing you agree that your work is released under the [Apache License 2.0](LICENSE).
