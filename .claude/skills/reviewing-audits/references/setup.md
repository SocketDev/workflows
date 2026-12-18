# Make a clean copy

Use a private Linux machine with Git, Bash, GitHub CLI, and Python 3.12.
Run these steps from the `workflows` folder. Use the same shell for each step.
If a command fails, stop and fix it first.

1. Run `gh auth status`. Make sure you can read the repo.
2. Copy **Scanned commit** from the log. If it is missing, open
   **Find tracked skills** or **Fetch the event commit**. Copy the first
   full ID next to `FETCH_HEAD`.
3. Run each line in Bash. Type the repo name and commit ID when asked.
   Agents can set the two values directly. Check the name and the ID
   before fetching any files. Do not paste a command from the log.

```sh
IFS= read -r -p 'Repo (owner/repo): ' repo
IFS= read -r -p 'Commit ID: ' sha
```

Check the name. It must be the right GitHub owner and repo. The ID must
have 40 hex digits. Start with a new folder and leave this copy alone.

```sh
work=$(mktemp -d)
gh repo clone "$repo" "$work/target" -- --no-checkout --depth=1
git -C "$work/target" fetch --depth=1 origin "$sha"
git -C "$work/target" checkout --quiet --detach "$sha"
git -C "$work/target" rev-parse HEAD
```

The last line must match the full ID. If it differs, stop.
Use the **Workflow commit** from the log to check out `workflows`.
Check that the tool versions in `.config/security-tools/manifest.json` match.
Keep this folder private. It holds the code and reports.
