# Socket workflows

The shared audit checks workflows, Claude settings, and skills before a PR
can merge. GitHub rulesets use custom properties to pick which repos to check.

## Fix a failed check

1. Open **Checks** → **Audit GitHub Actions** or **Audit Skills** on the PR.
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

### Reuse a skill scan

Skill scans run alongside the workflow checks. A PR to the default branch
can skip unchanged skills if the same audit passed on the same base tree
and runner image. Only pushes to that branch save proof. CI checks the
branch and hash with GitHub before it trusts a hit.

On a miss, CI checks past runs. Without proof, it scans every skill. Live
OSV checks always scan every skill.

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
  If a PR only edits workflows that other workflows can't call, we look up
  just the edited files. If every input changed, one online pass checks
  them all. Otherwise, the local checks still cover the full list.
- **Action files.** A push to the default branch can cache public action
  files pinned to a full commit SHA for up to five minutes. PRs can reuse
  them if GitHub confirms the branch and hash. If the job can't read that
  proof, it fetches the files again. Tags, repo status, and alerts stay live.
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
   with the tool you changed. For AgentShield, use `ecc-agentshield`.
3. For AgentShield or SkillSpector, [pack the tool](#pack-a-tool).
4. Run `npm test`. Commit the version file and the new files in
   `security-tools/` together.

Dependabot checks for GitHub Actions updates each week. Routine action
updates wait seven days. The repo also has Dependabot security updates
turned on.

For scanner bumps, AgentShield uses npm. Python 3.12 and pip install the
resolver using [pinned hashes](.config/uv-requirements.txt). Packages and dependencies must
be at least seven days old, even for security fixes. All tools must verify
before locks change.

### Pack a tool

The weekly job updates the hashes for you. For a manual bump on Ubuntu
24.04 x64, use [the pinned Node.js release](.config/runtimes.json).
SkillSpector also needs the pinned Python release. Node.js packs the
files without running code from the new Python packages.

1. Run `export RUNNER_TEMP=$(mktemp -d)`.
2. Run `bash scripts/agentshield/package.sh` or `bash scripts/skillspector/package.sh`.
3. Copy the lock and archive hashes to `security-tools/<tool>-archive.json`.
   For SkillSpector, also set `patchSha256` to the printed patch hash.
   Repack it when the patch or Node.js compressor changes.

On `master`, the [publish job](.github/workflows/publish-security-tools.yml)
checks each tool and uploads only missing versions to
`ghcr.io/socketdev/workflows/security-tools`. Each tool has its own tag
and download. A change to one tool leaves the rest in place.

GitHub makes new packages private. After the first upload, open the
package and choose **Package settings → Change visibility → Public**.
Rerun the publish job to check that anyone can download the tools.
This one-time change is permanent.

### How CI checks downloads

- Ubuntu 24.04 supplies Git and system tools. CI checks SHA-256 before
  unpacking Python or Node. It fetches Node only when needed.
- Both npm installs require exact registry files and SHA-512 hashes.
- CI checks cached wheel names and SHA-256 before running linters.
  If needed, pip installs the locked dependencies.
- Repos download the public tools without a login. If a download is
  unavailable, CI installs that tool from its lock file. A bad hash stops
  the job.
- jactionlint uses its PyPI wheel. The next zizmor lock change switches
  the custom build to the new release wheel.

## Inspect an upstream action

Pick one command. CI skips this step.

- Checkout — `node scripts/init-upstream.mts actions-checkout`
- App tokens — `node scripts/init-upstream.mts actions-create-github-app-token`
- Node setup — `node scripts/init-upstream.mts actions-setup-node`
- Cache — `node scripts/init-upstream.mts actions-cache`

Each command fetches one tag at depth one, checks its commit against
[.gitmodules](.gitmodules), and puts `action.yml` and `src/` in the ignored
`upstream/` folder.
