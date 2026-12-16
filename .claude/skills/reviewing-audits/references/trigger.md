# Check what starts a workflow

1. Check the rule name. Only `dangerous-triggers` can use this review.
   First try a safer event. For Claude on comments, see if the
   [shared file](../../../../approved-workflows/claude-comment.yml) fits.
2. Read the whole workflow. Trace each job that has secrets or can write.
   If it can run code from a PR or act on untrusted input, stop and fix it.
   If you are unsure, ask an owner in private.
3. If the event is needed and safe, run this from `workflows`.
   At the prompt, paste the workflow path from the job.

```sh
IFS= read -r -p 'Workflow path: ' file
python3.12 -I scripts/review-audit.py "$work" "$repo" "$sha" trigger "$file"
```

You should see two hashes. The first ties the repo to the path. The second
matches the exact file. This step does not run zizmor. All other rules still apply.
