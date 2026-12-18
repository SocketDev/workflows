# Make a clean copy

Use a private Linux machine with Git, Bash, GitHub CLI, and Python 3.12.
Start in `workflows`. Use one shell. Stop if a step fails.

1. Run `gh auth status`. Check that you can read the repo.
2. Copy **Scanned commit** from the log. If it's missing, open
   **Find tracked skills** or **Fetch the event commit**.
   Use the first full ID next to `FETCH_HEAD`.
3. Enter the repo name and commit ID in Bash. An agent can set both
   values. Never paste a command from a log.

```sh
IFS= read -r -p 'Repo (owner/repo): ' repo
IFS= read -r -p 'Commit ID: ' sha
```

Check the owner and repo first. The ID must have 40 hex digits.
Use a new folder. Leave the files as they are.

```sh
work=$(mktemp -d)
gh repo clone "$repo" "$work/target" -- --no-checkout --depth=1
git -C "$work/target" fetch --depth=1 origin "$sha"
git -C "$work/target" checkout --quiet --detach "$sha"
git -C "$work/target" rev-parse HEAD
```

Stop if the last line differs from the full ID.
In `workflows`, check out the **Workflow commit** from the log.
Check the tool version in `.config/security-tools/manifest.json`.
Keep `$work` private. It holds the code and reports.
