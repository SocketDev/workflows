# Check what starts a workflow

Only `dangerous-triggers` can get this review. Try a safer event first.
For Claude on comments, check the [shared workflow](../../../../approved-workflows/claude-comment.yml).

Read the whole file. Trace each job that can write or read secrets.
If it can run PR code or act on input you can't trust, stop.
Fix that risk first. If in doubt, ask an owner in private.

[Get a clean copy](setup.md). Run these steps from `workflows`.
They install the pinned `zizmor` and scan the file.

```sh
RUNNER_TEMP="$work" bash scripts/install-scanners.sh zizmor
IFS= read -r -p 'Workflow path: ' file
python3.12 -I scripts/review-audit.py "$work" "$repo" "$sha" trigger "$file" --scan
```

Read `$work/reports/trigger.json` in private.
Check the alert and file before you get the hashes.

```sh
python3.12 -I scripts/review-audit.py "$work" "$repo" "$sha" trigger "$file"
```

The first hash links the repo and path. The next one checks the file.
Both need a `dangerous-triggers` alert for that path.
CI still checks all other rules.
