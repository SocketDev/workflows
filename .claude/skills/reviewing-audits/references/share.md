# Ask for a review

This repo is public. Keep names, links, file paths, rule IDs, counts, logs,
and reports out of the branch name, commit, PR, and comments. Give the
reviewer the evidence in private.

1. Run `git status --short` in `workflows`. If you see any files, use a fresh
   clone. Check that `origin` points to `SocketDev/workflows` with `git remote get-url origin`.
   Run `git fetch origin master` and `git switch --no-track -c review-audit origin/master`.
2. Make just one change. The script only prints a preview.
   - **A file name and a list.** Open that file in `scripts/baselines/`.
     If it is new, paste the JSON below the file name. If it exists, add
     only the new hashes to the matching list. Add the list if it is missing.
     Keep the other entries.
   - **Two hashes.** Add the pair to `reviewedFiles` in
     `scripts/reviewed-triggers.mts`. If the first hash is there, update
     its pair. Keep the order.
3. If nothing changed, stop. Check that the job used the latest workflow.
4. Stage just that file with `git add -- path-to-file`. Replace `path-to-file`
   with the file you edited. Run `git diff --cached`. You should see only
   the hashes and the lines needed to hold them. If you see more, stop.
5. Use the title below for the commit. Run `git log --oneline origin/master..HEAD`
   and `git diff origin/master...HEAD`. Expect one commit and just the change
   you checked. Stop if you see any other work.
6. With permission, run `git push -u origin review-audit`. [Open a PR](https://github.com/SocketDev/workflows/compare/master...review-audit)
   with the title and text below.

**Title**

`fix(ci): record a reviewed audit result`

**Summary**

> The same alerts can block new work after review. This change lets the
> check pass when the result still matches what we reviewed.
>
> The scan still runs. Changes can call for a fresh review.

Ask the workflow owners to check the PR. Keep the review folder private.
Delete the temporary copy and reports when the review is done.
