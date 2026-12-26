# Ask for a review

This repo is public. Share proof in private. Keep names, paths, links,
rule IDs, counts, logs, and reports out of the branch name, commit, PR,
and comments.

## Start a branch

In `workflows`, run `git status --short`. If it lists files, use a fresh clone.
Run `git remote get-url origin`. Check that it points to `SocketDev/workflows`.

Pick a free branch name. Use it in place of `review-audit-1` below.

```sh
git fetch origin master
git switch --no-track -c review-audit-1 origin/master
```

## Add the hashes

The tool prints a preview. Pick the case that fits.

- **A file name and a list.** Open the named file in `scripts/baselines/`.
  For a new file, paste the JSON below the name. For an old file, add
  just the new hashes to the right list. Make the list if needed.
  Keep the rest.
- **Two hashes.** Add the pair to `reviewedFiles` in `scripts/reviewed-triggers.mts`.
  Use the first hash as the key. Save the second as `current`.
  If the key is there, keep `current` and save the new hash as `next`.
  Both versions pass, so other PRs keep working until the change merges.
  If `next` is in use, keep the hash of the file on the default branch
  as `current`.

If there's no change, stop. Check which workflow ran.

## Check the patch

1. Run `git add -- path-to-file` with the path you changed.
   Run `git diff --cached`. Stop if you see more than the hashes
   and the lines that hold them.
2. Use `fix(ci): save a reviewed scan result` for the commit and PR title.
   Run `git log --oneline origin/master..HEAD` and `git diff origin/master...HEAD`.
   Check for one commit and only the change you saw.
3. Draft the PR with the [review form](../../../../.github/PULL_REQUEST_TEMPLATE/security-exception.md).
   Show it to the user. Wait for the user's OK to push and post.
4. Run `git push -u origin review-audit-1`. Open a PR to `master`.
   Add `?template=security-exception.md` to the compare URL to load the form.

Ask the workflow owners to check the PR. Keep the review folder private.
When the review ends, delete the temp copy and reports.
