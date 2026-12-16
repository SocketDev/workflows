# Socket workflows

The shared audit checks workflows, Claude settings, and skills before a PR
can merge. GitHub rulesets use custom properties to pick which repos to check.

## Fix a failed check

1. Open **Checks** → **Audit GitHub Actions** on the PR.
2. Find the first failed step. **Require successful scans** shows the final
   result. Scroll up for the cause.
3. Check all alerts. The other scans still run.
4. Push a fix or [ask for a review](#ask-for-an-exception).

| Tool | What can block a PR |
| --- | --- |
| jactionlint | Syntax errors, invalid workflow references, failed lookups, or a lookup batch over two minutes |
| zizmor | Medium or high risks, such as a bot check that lets the wrong users in |
| AgentShield | Critical findings in Claude rules, settings, or hooks. Logs show counts to protect secrets. |
| SkillSpector | New alerts or incomplete skill scans |

zizmor catches bot checks that jactionlint can miss. All jactionlint alerts
block PRs here. Other repos get warnings for extra policy rules. The [audit](.github/workflows/audit-gha-workflows.yml)
ignores local lint settings and inline exceptions.

## Set up Claude on comments

1. Install the [Claude GitHub App](https://github.com/apps/claude) in your SocketDev repo.
2. Add `ANTHROPIC_API_KEY` as a GitHub Actions secret.
3. Copy [claude-comment.yml](approved-workflows/claude-comment.yml) to
   `.github/workflows/claude-comment.yml`. Keep the name and contents as is.
4. Merge the file into the default branch.
5. Mention `@claude` in an issue or PR comment. Claude checks that you have
   write access before it replies.

The file runs in your repo. Ask for review if you edit it, change the action
version, rename it, link to it, or call a workflow in another repo.

## Ask for an exception

Open a PR here. Name the rule and explain how you limit risk.
Keep secrets and private repo details out of the PR.

- **Triggers.** Owners review exceptions to `dangerous-triggers`.
  A [one-off exception](scripts/reviewed-triggers.mts) matches one repo, path,
  and exact file. SocketDev repos can reuse the Claude template above.
- **Known alerts.** Each [baseline](scripts/baselines/) pins findings to one
  agent file or a whole skill folder. Known alerts still show up. Scan errors
  always block the PR. A finding that fails a scan also blocks the PR unless
  the baseline matches the input and findings. Name the file
  with the SHA-256 hash of `owner/repo` plus `.json`. Repos cannot approve
  their own exceptions.

## What the audit reads and sends

- **Git.** Each checkout pins one commit. Claude-only checks fetch config
  files. Links, workflows, and skills need the full tree.
- **Claude.** Shell and exec hooks in settings and plugin `hooks/hooks.json`
  must use tracked scripts. A missing or linked hook script fails. In JSON and
  Markdown copies, the exact quoted bearer values `socket-test-fake-token`
  and `socket-lib-test-fake-token` count as test data.
- **Imported rules.** If the Claude guide points to the root `AGENTS.md`, the
  audit reads that file from the PR commit. The Claude checks see the guide
  with those rules in place. AgentShield also reports on `AGENTS.md` itself.
  [Import scan](https://github.com/SocketDev/workflows/pull/44)
- **GitHub.** jactionlint checks action and workflow names, refs, and paths
  with GitHub. Other repos skip these lookups when a change leaves workflows,
  actions, Dependabot config, and `actions.lock` as they were. If any of
  those files is a symlink, we still check GitHub. Its target can change.
- **Images.** Pin images by digest to skip registry lookups. A Docker action
  can also name its next release in the root `action.yml` or `action.yaml`.
  The audit skips the lookup for `docker://ghcr.io/owner/repo:1.2.3` when
  the owner and repo match and the tag has three numeric parts.
  When online, jactionlint sends other image tags and names to Docker Hub
  (`auth.docker.io` and `registry-1.docker.io`) or `ghcr.io`. Only GHCR can
  get the job token, and only if a public request fails.
- **OSV.** SkillSpector uses local lists by default. For wider coverage,
  set the repo or org Actions variable `SOCKET_LIVE_OSV` to `true`. This
  sends package names and versions to `api.osv.dev`. An outage can then
  fail the scan.

Find scanner scripts under [scripts/workflows/audit](scripts/workflows/audit/).
AgentShield and SkillSpector share the code that checks known alerts.

## Run tests

Use Git, Bash, jq, yq v4, Python 3.12, and Node.js with npm. Run from the repo root.
See the [versions used in CI](.config/runtimes.json).

```sh
npm ci --ignore-scripts
npm ci --prefix security-tools --ignore-scripts
export AGENTSHIELD_BIN="$PWD/security-tools/node_modules/.bin/agentshield"
npm test
```

| To test just one part | Run |
| --- | --- |
| Tool versions and updates | `npm run test:fast` |
| Shell steps and local Git commands | `npm run test:mid` |
| A full checkout across repos, offline | `npm run test:slow` |

## Bump a scanner version

1. Edit the version in [security-tools.json](.config/security-tools.json).
2. Run `node scripts/update-security-tools.mts zizmor`. Replace `zizmor`
   with the tool you changed.
3. For SkillSpector, [pack the archive](#pack-the-skillspector-archive).
4. Run `npm test`. Commit the version file and the new files in
   `security-tools/` together.

Dependabot checks for GitHub Actions updates each week. Routine action
updates wait seven days. The repo also has Dependabot security updates
turned on.

For scanner bumps, AgentShield uses npm. Python 3.12 and pip install the
resolver using [pinned hashes](.config/uv-requirements.txt). Packages and dependencies must
be at least seven days old, even for security fixes. All tools must verify
before locks change.

### Pack the SkillSpector archive

1. On Ubuntu 24.04 x64, put the pinned Python on `PATH`. Install `zstd`
   if it is missing. Run the next steps from the repo root.
2. Run `export RUNNER_TEMP=$(mktemp -d)`, then
   `bash scripts/skillspector/package.sh`.
3. Copy the two hashes into [skillspector-archive.json](security-tools/skillspector-archive.json).
   Use the first for `lockSha256` and the second for `archiveSha256`.

When the inputs change on `master`, the [publish job](.github/workflows/publish-skillspector.yml)
checks both hashes before it uploads the archive to GitHub Container Registry (GHCR).

### How CI checks downloads

- Ubuntu 24.04 supplies Git and system tools. CI checks SHA-256 before
  unpacking Python or Node. It fetches Node only when needed.
- Both npm installs require exact registry files and SHA-512 hashes.
- CI checks cached wheel names and SHA-256 before running linters.
  If needed, pip installs the locked dependencies.
- Grant repos read access to the SkillSpector and zizmor packages under
  **Manage Actions access** in GHCR. If the archive is missing or GHCR is
  unavailable, CI uses the locked wheels. A bad GHCR hash stops the job.
  The next zizmor lock change switches CI back to the PyPI release.

## Inspect an upstream action

Pick one command. CI skips this step.

- Checkout — `node scripts/init-upstream.mts actions-checkout`
- App tokens — `node scripts/init-upstream.mts actions-create-github-app-token`
- Node setup — `node scripts/init-upstream.mts actions-setup-node`
- Cache — `node scripts/init-upstream.mts actions-cache`

Each command fetches one tag at depth one, checks its commit against
[.gitmodules](.gitmodules), and puts `action.yml` and `src/` in the ignored
`upstream/` folder.
