# Workflows

Socket’s GitHub rulesets select repositories for the workflow audit using
repository custom properties. The audit scans the selected repository using the
tools pinned in this repository. A finding does not skip later scanners.
SkillSpector loads once and checks every skill. The job fails at the end if
any required scan failed.

A repo can track old agent and skill alerts in `scripts/baselines/`.
The file name is the SHA-256 of the repo name, including its owner.
Each entry binds the report to one agent file or a full Git skill tree.
The audit still scans each input and prints counts. A changed input with
alerts, a new finding, or a scan error blocks the PR. Review any change
to these hashes here. A PR in the scanned repo cannot set its own baseline.

Each checkout fetches one pinned commit. The audit first reads tracked paths.
Claude-only scans check out their config files. Workflow and skill scans keep
the full project tree, as do scans that need linked Claude files. Consumer
jobs check out just the scanner scripts, locks and Node pin from this repo.

The audit reads shell and exec hooks from Claude settings and plugin
`hooks/hooks.json` files. It reads each script from the event commit. Missing,
untracked or linked scripts fail the check. AgentShield logs counts only.
In JSON and Markdown scan copies, it treats the exact quoted bearer values
`socket-test-fake-token` and `socket-lib-test-fake-token` as test data.

jactionlint checks syntax and runs its default rules with strict online lookups.
Here, all reported levels block changes. Other repos get a warning for extra
policy findings. Failed lookups, correctness errors and medium or higher
zizmor findings block changes everywhere.
The online batch has two minutes to finish. A timeout fails the check and
lets the later scanners run.

jactionlint sends action and workflow names, refs, and file paths to GitHub
to verify references. It also sends unpinned image names and tags to Docker
Hub (`auth.docker.io` and `registry-1.docker.io`) or `ghcr.io` to get digests.
Docker Hub gets no GitHub token. GHCR may get the job token if an anonymous
request fails. Pin images by digest to skip these registry requests.
`SOCKET_LIVE_OSV` controls SkillSpector only.

Keep zizmor for checks such as negated bot identity tests that jactionlint misses.
jactionlint ignores consumer lint settings and inline exceptions.
The shared audit ignores consumer zizmor settings. Reviewed workflows can use
comment and completion triggers. The exception covers only
`dangerous-triggers` and expires if the repo, path or contents change.
Propose any exceptions here for review by the workflow owners.

SkillSpector checks dependencies against its bundled advisory lists by default.
These lists cover fewer advisories than live OSV. To send package names and
versions to api.osv.dev, set the repository or organization Actions variable
`SOCKET_LIVE_OSV` to `true`. In live mode an outage can trigger a finding or
an incomplete scan and fail the check. Local checks do not depend on OSV.

## Update a scanner

Edit the version in `.config/security-tools.json`, then regenerate its lock. For
example:

```sh
node scripts/update-security-tools.mts zizmor
```

The updater uses npm for AgentShield. For Python tools, Python 3.12 and pip
install the resolver from the hashes in `.config/uv-requirements.txt`. It selects npm packages and Python wheels published at least seven days
ago, including dependencies. It writes the locks after all selected tools pass
verification. Commit the manifest and generated files in `security-tools/`
together.

## GitHub Actions cache

The audit restores the linter wheels first. It checks each wheel’s exact
filename and SHA-256 against the lock before using its native binary. If a
future linter wheel needs Python dependencies, pip installs the locked wheels.

The audit uses Git and system tools from GitHub’s Ubuntu 24.04 runner. The
Node and Python versions and SHA-256 hashes live in `.config/runtimes.json`.
The job checks each archive before unpacking it. Python includes pip and Node
includes npm. Both npm installs require exact registry tarballs and SHA-512
integrity in their lockfiles.

The job restores the Node archive when a scan or test needs it and checks
its SHA-256. For skills, it pulls the private SkillSpector archive
from GHCR and checks its SHA-256 before extraction. Grant each consumer repo
read access under **Manage Actions access** on the package. If the package is
missing or the repo cannot read it, the scan uses the locked wheels. A bad
archive checksum stops the job.

The publisher builds the archive on changes to its inputs on `master`.
When updating SkillSpector, run `bash scripts/skillspector/package.sh` on
Ubuntu 24.04 x64 with the pinned Python and a fresh `RUNNER_TEMP`. Copy the
two hashes into `security-tools/skillspector-archive.json` with the lock
change. The publisher checks both hashes before uploading to GHCR.

## Inspect an upstream action

Checkout, Node setup, and caching link to their reference commits in
`.gitmodules`. Run `node scripts/init-upstream.mts actions-checkout`,
`node scripts/init-upstream.mts actions-setup-node`, or
`node scripts/init-upstream.mts actions-cache` when reviewing an upstream
change. Each command fetches one tag at depth one, checks its commit, and checks
out `action.yml` and `src/` under the ignored `upstream/` directory. CI skips
this step.

## Run the tests

`npm test` runs all three lanes in one Vitest invocation. Use
`npm run test:fast` for manifest and updater checks, `npm run test:mid` for
shell steps and local Git operations, or `npm run test:slow` for the full
offline cross-repo checkout.
