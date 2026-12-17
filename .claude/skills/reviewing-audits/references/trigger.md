# Check what starts a workflow

1. Check the rule name. Only `dangerous-triggers` can use this review.
   First try a safer event. For Claude on comments, see if the
   [shared file](../../../../approved-workflows/claude-comment.yml) fits.
2. Read the whole workflow. Trace each job that has secrets or can write.
   If it can run code from a PR or act on untrusted input, stop and fix it.
   If you are unsure, ask an owner in private.
3. Install the pinned zizmor from this trusted checkout on your private Linux machine.
   Run these commands from `workflows` after the setup steps.

```sh
RUNNER_TEMP="$work" bash scripts/install-scanners.sh zizmor
IFS= read -r -p 'Workflow path: ' file
python3.12 -I scripts/review-audit.py "$work" "$repo" "$sha" trigger "$file" --scan
```

4. Read `$work/reports/trigger.json` in private. Then ask for the exception hashes.

```sh
python3.12 -I scripts/review-audit.py "$work" "$repo" "$sha" trigger "$file"
```

The first hash ties the repo to the path. The second matches the exact file.
The helper requires a `dangerous-triggers` alert for that file. All other rules
still apply in CI.
