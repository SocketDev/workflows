# Workflows

Socket’s GitHub rulesets select repositories for the workflow audit using
repository custom properties. The audit scans the selected repository using the
tools pinned in this repository. Workflow checks run first. A failed check
stops later scanners from starting. SkillSpector loads once per job. It checks
one skill at a time and stops when a skill fails.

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

The job image digest pins Python, pip and the system tools. The Node archive
and SHA-256 are pinned together in `.config/node-linux-x64.sha256`. Node
includes npm. Both npm installs require exact registry tarballs and SHA-512
integrity in their lockfiles.

After the workflow checks pass, the job restores the Node archive and
SkillSpector wheels it needs. It verifies the Node checksum and each wheel’s
filename and hash. A cache miss or damaged entry triggers a fresh download.
Only verified downloads go into the cache. GitHub controls which branches and
PRs can read them.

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
