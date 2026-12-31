# Contributing to Open Fieldwork

Thank you for wanting to help. This page takes you from a fresh clone to a merged pull request. Everyone taking part
follows the [code of conduct](CODE_OF_CONDUCT.md).

Found a security problem? Please do not open an issue; use the private form in [SECURITY.md](SECURITY.md).

## Ways to help

- **Report a bug** with the [bug form](https://github.com/niyasnext/Open-Fieldwork/issues/new?template=bug_report.yml). Steps that make it
  happen are worth more than anything else.
- **Improve the documentation.** A sentence that confused you confuses others too.
- **Share how your trade works.** What does a day look like in your business, and where does the app get in the way? Tell
  us in [Discussions](https://github.com/niyasnext/Open-Fieldwork/discussions); you do not need to write code.
- **Fix or build something**, as described below.

## Pick a first issue

Issues labeled [good first issue](https://github.com/niyasnext/Open-Fieldwork/issues?q=is%3Aopen+label%3A%22good+first+issue%22) are small and
name the files involved and what "done" means. [Help wanted](https://github.com/niyasnext/Open-Fieldwork/issues?q=is%3Aopen+label%3A%22help+wanted%22)
issues are ready to be picked up, but bigger.

Leave a comment that you are working on it, so that nobody does the same work. No permission is needed for small fixes.
For a new feature, a new dependency, or a change to the database or the API, please agree on the approach in an issue
before you write the code; it saves you from building something that cannot be merged.

If you comment and then run out of time, just say so. An issue without news for two weeks is free for someone else.

## Set up

You need Node.js 22.12 or newer (`.nvmrc` has the version CI uses), pnpm, and Docker with Compose v2.

```bash
git clone https://github.com/niyasnext/Open-Fieldwork.git open-fieldwork   # or your fork
cd open-fieldwork
pnpm quickstart
```

`pnpm quickstart` installs everything and starts the app with demo data. After that, `pnpm dev` starts it again. The API
and the web app reload when you save a file. More in [local development](docs/getting-started/local-development.md).

## Find your way around

[AGENTS.md](AGENTS.md) has a code map and the conventions on one page; it is written for AI agents but is just as useful
to people. The [architecture overview](docs/architecture/overview.md) goes deeper, and each feature has a page in
[docs/features](docs/README.md#feature-reference) that says how it must behave.

The rules that matter most:

- The API decides. Business rules, money and permissions live in `apps/api`; the web app only shows them.
- Money is whole cents, and totals are calculated on the server.
- Every query is limited to the signed-in user's company.
- A change to the database is a **new** migration, numbered after the last one. Never edit an existing one, the baseline
  included.
- New behavior comes with a test and an updated page in `docs/`.

## Check your change

| Command                                                | What it checks                                                    | Needs Docker | About   |
| ------------------------------------------------------ | ----------------------------------------------------------------- | ------------ | ------- |
| `pnpm check`                                           | Formatting, lint, types and all unit tests                        | no           | 30 s    |
| `pnpm build`                                           | Production build                                                  | no           | 15 s    |
| `pnpm test:integration`                                | The compiled API against a real database, storage and mail server | yes          | 1–5 min |
| `pnpm test:e2e`                                        | The main path through the screens, in a real browser              | yes          | 1 min   |
| `pnpm test:migrations`                                 | The rules inside the database, and the upgrade from 0.1.0         | yes          | 2–5 min |
| `node scripts/check-migrations.mjs --base origin/main` | No existing migration was edited                                  | no           | 1 s     |

Always run the first two. Run the integration tests when you change the API, the database, file storage or email, after
`pnpm build`, because they use the compiled code. While you work, name what you need:

```bash
pnpm test:integration quotes deposits
```

Run the browser tests when you change a screen on the way from a new client to a payment. They need Chromium once, and
the ports of `pnpm dev`, so stop that first:

```bash
pnpm exec playwright install chromium
pnpm build
pnpm test:e2e
```

`pnpm test:e2e field-schedule` runs one file and `--headed` shows the browser. A failed test leaves its trace in
`test-results/e2e`, and the message says how to open it. In a new test in `tests/e2e`, find elements by role and label,
not by CSS class, and do not depend on today's date.

`pnpm format` and `pnpm lint:fix` repair most formatting and lint complaints. A pre-commit hook does this for the files
you commit.

## Branches and commits

- Branch from `main`, with a name that says what it is: `fix/deposit-rounding`, `docs/backup-guide`.
- Write the first line of a commit as an instruction, up to about 70 characters, and explain the reason below it when it
  is not obvious:

  ```text
  Refuse deposits larger than the quote total

  A deposit of 100% plus tax could exceed the total after a discount was added.

  Signed-off-by: Your Name <you@example.com>
  ```

- Pull requests are squashed into one commit, so you need not tidy up your branch.

### Sign-off (DCO)

Contributions are accepted under the project's [Apache-2.0 license](LICENSE). There is no contributor license agreement to
sign. Instead, each commit carries a `Signed-off-by` line, with which you confirm the
[Developer Certificate of Origin](https://developercertificate.org/): in short, that you wrote the change or have the
right to submit it under this license. Git adds the line for you:

```bash
git commit -s
```

The email must be the one of the commit's author. GitHub's `…@users.noreply.github.com` address is fine if you prefer to
keep yours private. Forgot it? `git rebase --signoff origin/main && git push --force-with-lease` repairs the branch.

### Using AI tools

AI-assisted contributions are welcome. A person must still stand behind them: you have read every line, run the checks,
tried the change yourself, and can explain it in the review. You sign off the commit, not the tool. Please say in the
pull request if large parts were generated. Pull requests that nobody has read before sending them are closed.

## Open a pull request

A good pull request:

- does one thing, and is small enough to read in one sitting;
- says what changes and why, and links the issue;
- shows screenshots of interface changes, on a desktop and at phone width;
- has a test that fails without the change;
- updates `docs/`, and `.env.example` with the [configuration reference](docs/getting-started/configuration.md) if there is
  a new setting.

Drafts are welcome if you want early feedback.

## What happens next

CI runs the same checks as above, plus a sign-off check, a build of the containers, a secret scan and a dependency
check. It needs no secrets, so it also runs for forks. For a first contribution, GitHub waits for a maintainer to start
it.

A maintainer tries to give a first answer within a week. If two weeks pass without one, please comment on the pull
request; it was missed, not ignored. The review looks at correctness, security, data that already exists in
installations, tests and readability. Remarks marked "nit" are optional.

One maintainer's approval is enough to merge, see [GOVERNANCE.md](GOVERNANCE.md). Your change is in the next release, and
the release notes name you.

## Releases (for maintainers)

1. Set the version in the root `package.json` and in the three workspace packages.
2. In `CHANGELOG.md`, move the entries from "Unreleased" to a section with the version and date. Mention new migrations,
   new settings and anything an operator must do.
3. Merge that to `main`, then push the tag: `git tag -a v0.3.0 -m "Open Fieldwork 0.3.0" && git push origin v0.3.0`.
4. The release workflow checks that the tag, version and changelog agree and runs the checks. It then builds, starts and
   publishes the container images for amd64 and arm64, and at last the release with the changelog section and the list of
   merged pull requests.
5. Check the result: the release page shows the new version, and the three images can be
   [downloaded](docs/getting-started/self-hosting.md#2-get-the-images-and-start) without signing in to the registry. They
   have been public since 0.2.0. If a download asks for a sign-in, make that package public under **Packages**, then
   **Package settings**.
