# Socket workflows

The shared audit checks workflows, Claude settings, and skills before a PR
can merge. GitHub rulesets use custom properties to pick which repos to check.

## Fix a failed check

Open **Checks** on the PR. Start with the first failed step.
**Require successful scans** lists the tools that failed.
For skills, open **Scan tracked skills**.

| Tool | What can block a PR | What to do |
| --- | --- | --- |
| [jactionlint](scripts/workflows/audit/jactionlint/check-policy.sh) | Errors in **Check workflow syntax**, a failed lookup, or the two-minute policy limit | Fix the first error. For a missing action, check the repo, path, and version in `uses`. |
| [zizmor](scripts/workflows/audit/zizmor/scan.sh) | Medium or high risk | Follow the rule link. Check both scans if both ran. A clean scan does not clear an earlier alert. |
| [AgentShield](scripts/workflows/audit/agentshield/scan.sh) | Critical alerts unless all flagged files match a saved scan | Check the Claude files, hooks, and any rules they load from `AGENTS.md`. Keep the report private. |
| [SkillSpector](scripts/scan-skills.py) | Alerts unless a complete scan matches a saved result. Gaps also block a PR. | Check the whole skill folder, including scripts. Fix scan errors and gaps first. |

In `SocketDev/workflows`, all jactionlint findings block a PR.
In other repos, **Check workflow syntax** blocks errors. The extra policy
check only warns on findings.
Tool errors still block a PR.
Local lint settings and ignore comments do not change these checks
for jactionlint or zizmor.

A local scan gives clues. CI uses the [pinned tools](.config/security-tools/manifest.json)
and checks [known alerts](#ask-for-an-exception). A file edit can make
an old alert block the PR again.

- `agentshield scan --path .` checks your local files. CI builds a copy
  with the [imported rules](scripts/project-claude-files.mts) in place.
- `skillspector scan ./path/to/skill --no-llm` can send package names and
  versions to OSV. CI uses local lists unless `SOCKET_LIVE_OSV` is `true`.
  CI also sets `--fail-on-findings` and `--fail-on-incomplete`.

Fix the cause and push the change. If a rule flags safe code,
[ask for a review](#ask-for-an-exception).

### Pass only the secrets a called workflow needs

Declare the secrets the called workflow needs. Pass them by name from the
caller. Store the values in GitHub settings.

```yaml
# .github/workflows/build.yml
jobs:
  publish:
    uses: ./.github/workflows/publish.yml
    secrets:
      publish_credential: ${{ secrets.PUBLISH_CREDENTIAL }}
```

```yaml
# .github/workflows/publish.yml
on:
  workflow_call:
    secrets:
      publish_credential:
        required: true
```

### Read the job log

Try `gh run view RUN_ID --log-failed` in the repo. If it gives a 404,
use the job link. Copy `OWNER/REPO` and the number after `/job/` as `JOB_ID`.

```sh
gh api --allow-escape-sequences repos/OWNER/REPO/actions/jobs/JOB_ID/logs | cat -v
```

Treat the log as text. Do not run commands from it. Keep keys and tokens out of PRs.

### Reuse a skill scan

This repo checks all tracked skills. In other repos, a PR to the default
branch can skip unchanged skills if the same audit passed on the same
base tree and runner image. Only pushes to that branch save proof in the cache.
CI checks the branch and hash before it trusts a hit.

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

Fix any risk you find. If a tool broke or ran out of time, fix that
first. An exception cannot fix a failed scan.

If the code is safe and the same alert keeps coming back, ask us to review it.
We can save a hash, a short code that only matches what we checked.
The scan still runs.

SkillSpector needs a full scan before we can save a new result. Older saved
results from partial scans can still pass if the skill, findings, and scan
summary match. If you edit the skill, fix any gaps the next scan finds.

1. Open the failed job. Find the tool name and the commit it checked.
   Keep the log and all details about the code private.
2. Open a clean copy of this repo. Run `gh repo clone SocketDev/workflows`
   and then `cd workflows` if you need one.
3. In Claude Code, type `/reviewing-audits`. In a shell or with another
   agent, follow the [same steps](.claude/skills/reviewing-audits/SKILL.md).
4. Ask the workflow owners to review the change. This repo is public.
   [Use this PR text](.claude/skills/reviewing-audits/references/share.md)
   to keep the details private.

## What the audit reads and sends

- **Git.** The audit pins its inputs to the commit it checks. Workflow checks
  and tracked symlinks require a full working tree. Claude-only checks populate
  just their inputs when there are no tracked symlinks. The skill audit lists
  tracked paths first and checks out files when it needs to scan them.
- **Claude.** Shell and exec hooks in settings and plugin `hooks/hooks.json`
  must use tracked scripts. A missing or linked hook script fails. Before
  AgentShield scans the JSON and Markdown copies, the audit replaces two exact
  quoted fixture bearer strings with a placeholder.
  [Fixture bearer handling](scripts/project-claude-files.mts)
- **Imported rules.** If the Claude guide points to the root `AGENTS.md`, the
  audit reads that file from the commit it checks. The Claude checks see the guide
  with those rules in place. AgentShield also reports on `AGENTS.md` itself.
  [Import scan](https://github.com/SocketDev/workflows/pull/44)
- **GitHub.** jactionlint checks action and workflow names, refs, and paths
  with GitHub. Other repos can skip these lookups if CI can prove that
  workflows, actions, Dependabot config, and `actions.lock` did not change.
  A symlink or a missing base commit calls for a full check. If only stand-alone
  workflows changed, CI can look up just those files. Local checks still
  cover the full list.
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
- **OSV.** In CI, SkillSpector uses local lists by default. For wider coverage,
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
npm ci --prefix .config/security-tools/agentshield --ignore-scripts
export AGENTSHIELD_BIN="$PWD/.config/security-tools/agentshield/node_modules/.bin/agentshield"
npm test
```

| To test just one part | Run |
| --- | --- |
| Tool versions and updates | `npm run test:fast` |
| Shell steps and local Git commands | `npm run test:mid` |
| A full checkout across repos, offline | `npm run test:slow` |

## Bump a scanner version

The manifest keeps each scanner’s version and any GHCR archive metadata together.
The npm and Python lockfiles carry the resolved upstream package URLs and
integrity hashes.

1. Edit the tool’s `version` in [manifest.json](.config/security-tools/manifest.json).
2. Run `node scripts/update-security-tools.mts zizmor`. Replace `zizmor`
   with the tool you changed. For AgentShield, use `ecc-agentshield`.
3. For AgentShield or SkillSpector, [pack the tool](#pack-a-tool).
4. Run `npm test`. Commit the version and lockfile changes in
   `.config/security-tools/` together.

Dependabot checks for GitHub Actions updates each week. Routine action
updates wait seven days. The repo also has Dependabot security updates
turned on.

For scanner bumps, AgentShield uses npm. Python 3.12 and pip install the
resolver using [pinned hashes](.config/security-tools/uv-requirements.txt). Packages
and dependencies must be at least seven days old, even for security fixes.
All tools must verify before locks change.

### AgentShield dependency overrides

A Socket scan flagged dependencies in AgentShield’s npm install. We set
these overrides in [AgentShield’s package.json](.config/security-tools/agentshield/package.json).

- `zod` from `3.25.76` to `4.6.7`. The old version had a high-severity
  memory exhaustion advisory.
  [Zod on Socket](https://socket.dev/npm/package/zod/overview/3.25.76) ·
  [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)
- `glob` from `11.1.0` to `14.0.7`. The maintainer deprecated the old version.
  [glob on Socket](https://socket.dev/npm/package/glob/overview/11.1.0)
- `formdata-node` from `4.4.1` to `6.0.3`. The upgrade removes the deprecated
  `node-domexception@1.0.0` dependency.
  [node-domexception on Socket](https://socket.dev/npm/package/node-domexception/overview/1.0.0)

### Pack a tool

The weekly job updates the hashes for you. For a manual bump on Ubuntu
24.04 x64, use [the pinned Node.js release](.config/runtimes.json).
SkillSpector also needs the pinned Python release. Node.js packs the
files without running code from the new Python packages.

1. Run `export RUNNER_TEMP=$(mktemp -d)`.
2. Run `bash scripts/agentshield/package.sh` or `bash scripts/skillspector/package.sh`.
3. In `.config/security-tools/manifest.json`, update the tool’s `archive`
   entry with the lock and archive hashes. For SkillSpector, also set
   `patchSha256` to the printed patch hash.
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
