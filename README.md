# Socket workflows

The shared audit checks GitHub Actions, Claude settings, and skills.
GitHub rules pick which repos need the checks to merge a PR.

## Fix a failed check

Open **Checks** on the PR. Find the first failed step.
See **Require successful scans** for workflow and Claude errors.
For skills, open **Scan tracked skills**.

| Tool | What blocks a PR | What to do |
| --- | --- | --- |
| [jactionlint](scripts/workflows/audit/jactionlint/check-policy.sh) | Syntax errors, failed lookups, or the two-minute limit. All findings block this repo. | Fix the first error. Check the repo, path, and version in `uses`. |
| [zizmor](scripts/workflows/audit/zizmor/scan.sh) | A medium or high risk | Open the rule link. If two scans ran, check both. Either can fail. |
| [AgentShield](scripts/workflows/audit/agentshield/scan.sh) | A critical alert unless all flagged files in that scan match a saved review | Check Claude files, hooks, and rules from `AGENTS.md` in private. |
| [SkillSpector](scripts/scan-skills.py) | Alerts or gaps with no matching [saved review](#ask-for-an-exception) | Check the skill folder and its scripts. Fix gaps first. |

In other repos, **Check workflow syntax** blocks errors. The extra
`jactionlint` policy check warns on findings. Tool errors still block a PR.
Local rules and ignore comments don't change these checks for `jactionlint`
or `zizmor`.

CI uses [pinned tools](.config/security-tools/manifest.json).
A local scan can give a different result.

- `agentshield scan --path .` reads local files. CI uses a copy with
  [imported rules](scripts/project-claude-files.mts) in place.
- `skillspector scan ./path/to/skill --no-llm` can send package names and
  versions to OSV. CI uses local lists unless `SOCKET_LIVE_OSV` is `true`.
  It sets `--fail-on-findings` and `--fail-on-incomplete`.

Use the guide in the failed step to read the full report in private.
Fix the cause. Run the check again. If the code is safe and the alert
stays, [ask for a review](#ask-for-an-exception).

For a skill edit, [trace the changed step](.claude/skills/reviewing-audits/references/behavior.md).
Check which files each run can read, send, or delete.

### Pass only the secrets a called workflow needs

Store secrets in GitHub settings. List the ones the called workflow
needs. Pass each one by name.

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

Run `gh run view RUN_ID --log-failed` in the repo. If you get a 404,
use the job link. Copy `OWNER/REPO`. Use the number after `/job/` for `JOB_ID`.

```sh
gh api --allow-escape-sequences repos/OWNER/REPO/actions/jobs/JOB_ID/logs | cat -v
```

Treat the log as text. Do not run commands from it. Keep keys and tokens out of PRs.

### Reuse a skill scan

This repo scans all tracked skills. In other repos, PRs and merge groups
for the default branch can skip skills that didn't change. CI needs proof
that the same audit passed on the same base tree and runner image.
Only pushes to the default branch save that proof in the cache.

On a miss, CI checks past runs. With no proof, it scans all skills.
Live OSV checks always scan all skills.

### Scan shared skill files

A skill can use a file outside its folder. A link alone can leave it
out of the scan. To check it too, add `SKILL.inputs.json` next to
`SKILL.md`. List each path from the repo root. Add any scripts those
files call.

```json
["scripts/check.sh", "docs/review.md"]
```

- List 1 to 64 files that Git tracks outside the skill. List each once.
- Use `/` in paths. Skip links, folders, submodules, and other `SKILL.md` files.
- Keep the list at or below 64 KiB. The files can total up to 4 MiB.
- Leave `shared-inputs/` free in the skill folder. A skill at the repo
  root can't use a list. Its folder spans the whole repo.

CI and private scans use a copy. In the report, look for
`shared-inputs/scripts/check.sh` to check `scripts/check.sh`.
If a listed file is missing or the scan skips it, the check fails.

A change to a shared file calls for a new scan of each skill that lists it.
It also voids the old review. If Git lacks the list, CI scans that skill
after checkout. Check each path the PR drops from the list.

## Set up Claude on comments

1. Install the [Claude GitHub App](https://github.com/apps/claude) in your SocketDev repo.
2. Add `ANTHROPIC_API_KEY` as a GitHub Actions secret.
3. Copy [claude-comment.yml](approved-workflows/claude-comment.yml) to
   `.github/workflows/claude-comment.yml`. Keep the name and contents.
4. Merge the file into the default branch.
5. Tag `@claude` in an issue or PR comment. Claude checks that you
   have write access before it replies.

The file runs in your repo. Ask for review if you edit, rename, or link
to it. This includes a change to the action version or a call to a
workflow in a different repo.

## Ask for an exception

Fix real risks, tool errors, and timeouts first. For a safe step that
still gets flagged, we can save a hash. It ties the review to the files
and results we checked. The scan still runs. A file change can block the PR again.

New SkillSpector reviews need a full scan. An old partial scan can
still pass if the skill, alerts, and scan summary match the saved result.

1. Find the tool and commit ID in the failed job. Keep the log private.
2. Use a clean copy of this repo. To get one, run `gh repo clone SocketDev/workflows`.
   Then run `cd workflows`.
3. In Claude Code, type `/reviewing-audits`. In a shell or with a different
   agent, use the [same steps](.claude/skills/reviewing-audits/SKILL.md).
4. Ask the workflow owners to review the patch. This repo is public.
   [Use this PR text](.claude/skills/reviewing-audits/references/share.md)
   to keep details private.

## What the audit reads and sends

- **Git** checks out the full tree for workflow checks. For Claude alone,
  it gets just the files it needs unless Git tracks a symlink.
  The skill job lists paths first. It gets the files if a scan must run.
- **Claude hooks** must point to scripts Git tracks. A missing script or
  a link can fail the check. In the copy it scans, the audit masks
  [two exact test tokens](scripts/project-claude-files.mts) in JSON and Markdown.
- **Imported rules** come from the root `AGENTS.md` at the commit under
  review. If the Claude guide imports it, the audit adds those rules to
  the copy. AgentShield [checks the file too](https://github.com/SocketDev/workflows/pull/44).
- **GitHub** gets names, paths, and refs from `jactionlint`. Other repos
  can skip lookups if workflows, actions, Dependabot files, and `actions.lock`
  stay the same. A missing base or a link in those inputs calls for a full
  check. For edits to stand-alone workflows, CI can look up just those files.
  Local checks still cover the full list.
- **Public action files** pinned to a full commit ID can stay in the
  cache for up to five minutes. A push to the default branch can save them.
  PRs can use them if GitHub confirms the branch and hash.
  Tags, repo status, and alerts stay live.
- **Images** pinned by digest can skip lookups. A root `action.yml` or
  `action.yaml` can name its own repo's next image, such as
  `docker://ghcr.io/owner/repo:1.2.3`. The tag must have three numeric parts.
  Online, `jactionlint` can send other names and tags to Docker Hub
  (`auth.docker.io` and `registry-1.docker.io`) or `ghcr.io`.
  Only GHCR can get the job token, and only if a public request fails.
- **OSV** gets package names and versions at `api.osv.dev` if you set the
  repo or org Actions variable `SOCKET_LIVE_OSV` to `true`.
  If OSV is down, the scan can fail.

See the [audit scripts](scripts/workflows/audit/) and the
[checks for saved alerts](scripts/audit-baseline.py).

## Run tests

Use Git, Bash, `jq`, `yq` v4, Python 3.12, and Node.js with `npm`.
See the [CI versions](.config/runtimes.json). Run from the repo root.
Set `ZIZMOR_FIXTURE_BIN` to the full path to `zizmor` to run the preview tests.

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

The [weekly job](.github/workflows/weekly-scanner-updates.yml) checks
the tools in [manifest.json](.config/security-tools/manifest.json).
It skips new versions with OSV alerts. The lock scripts use a seven-day
cutoff for packages, even for a fix. They check all chosen tools before
they write the locks.

To bump a tool by hand, use these steps.

1. Change its `version` in the manifest.
2. Run `node scripts/update-security-tools.mts zizmor`. Replace `zizmor`
   with the tool name. For AgentShield, use `ecc-agentshield`.
3. For AgentShield or SkillSpector, [pack the tool](#pack-a-tool).
4. Run `npm test`. Commit the new pins and locks in `.config/security-tools/`
   in one patch.

AgentShield uses `npm`. Check its [three overrides](.config/security-tools/agentshield/README.md)
by hand. Python 3.12 and `pip` install `uv` with [pinned hashes](.config/security-tools/uv-requirements.txt).
Dependabot checks GitHub Actions each week. Routine bumps wait seven days.

### Pack a tool

The weekly job updates hashes for changed locks. To do it by hand,
use Ubuntu 24.04 x64 and [the pinned Node.js version](.config/runtimes.json).
For SkillSpector, use the pinned Python too.

1. Run `export RUNNER_TEMP=$(mktemp -d)`.
2. Run `bash scripts/agentshield/package.sh` or `bash scripts/skillspector/package.sh`.
3. In the manifest, set `archive.lockSha256` and `archive.archiveSha256`
   to the hashes the script prints. For SkillSpector, set `archive.patchSha256`
   too. Pack it again if the patch or Node.js code that packs it changes.

On `master`, the [publish job](.github/workflows/publish-security-tools.yml)
checks each tool. It sends missing builds to
`ghcr.io/socketdev/workflows/security-tools`. Each tool has its own tag.

New GitHub packages start out private. After the first upload, open
**Package settings → Change visibility → Public**. This change is permanent.
Run the job again to check public access.

### How CI checks downloads

- CI checks SHA-256 before it unpacks Python or Node.js on Ubuntu 24.04.
  It gets Node.js only when needed.
- Both `npm` installs need exact file URLs and SHA-512 hashes.
- CI checks cached Python wheel names and hashes. It can use `pip`
  to install the locked files.
- Repos can fetch public tools with no login. If GHCR is down, CI can
  use its lock file. A bad hash stops the job.
- `jactionlint` uses its PyPI wheel. When the `zizmor` lock hash changes,
  CI uses the locked wheel in place of the custom build.

## Inspect an upstream action

Pick one action. CI skips this step.

| Action | Command |
| --- | --- |
| Checkout | `node scripts/init-upstream.mts actions-checkout` |
| App tokens | `node scripts/init-upstream.mts actions-create-github-app-token` |
| Node setup | `node scripts/init-upstream.mts actions-setup-node` |
| Cache | `node scripts/init-upstream.mts actions-cache` |

Each command gets one tag and checks its commit against [.gitmodules](.gitmodules).
Look for `action.yml` and `src/` in the ignored `upstream/` folder.
