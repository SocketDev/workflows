# Check Claude settings

[Get a clean copy](setup.md). Use `npm` and the Node.js version in
`.config/runtimes.json`. Run these steps from `workflows`.

```sh
node scripts/check-npm-lock.mts .config/security-tools/agentshield
npm ci --prefix .config/security-tools/agentshield --ignore-scripts --no-audit --no-fund
python3.12 -I scripts/review-audit.py "$work" "$repo" "$sha" claude --scan
```

Reports can hold secrets. Read `$work/reports/config.json` in private.
In the same folder, read `config-imports.json` if it's there.

Check all alerts, even small ones. Trace each hook, script, and rule.
If a step puts data at risk, fix it first.
Run this only if all alerts are safe.

```sh
python3.12 -I scripts/review-audit.py "$work" "$repo" "$sha" claude
```

Look for a file name and an `agentshield` list.
Each hash covers one file and all its alerts.
If that file changes, check it again.
