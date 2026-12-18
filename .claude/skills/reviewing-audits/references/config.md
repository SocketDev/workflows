# Check Claude settings

First, [get a clean copy](setup.md) of the code the job checked.

Use Node.js and npm. See `.config/runtimes.json` for the Node.js version.

1. Run from `workflows`. These steps make a copy of the files the job checks.

```sh
node scripts/check-npm-lock.mts .config/security-tools/agentshield
npm ci --prefix .config/security-tools/agentshield --ignore-scripts --no-audit --no-fund
python3.12 -I scripts/review-audit.py "$work" "$repo" "$sha" claude --scan
```

2. Open `$work/reports/config.json` in private. If there is a
   `config-imports.json` file, read it too. Reports can hold secrets.
   Check all alerts, even the small ones. Look at each hook, the script it
   calls, and any rules it loads.
3. If any step could put data at risk, fix the code. Only go on if all
   alerts are safe.

```sh
python3.12 -I scripts/review-audit.py "$work" "$repo" "$sha" claude
```

You should see a file name and an `agentshield` list. Each hash covers one
file and all its alerts. A change to that file calls for a new review.
