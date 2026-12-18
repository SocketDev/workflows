# Check a skill

Use the [setup guide](setup.md) to get the code the job checked.
Use Linux x64 with `curl` and `pip` for Python 3.12.

This scan uses local lists. If the job used live OSV data, stop.
Ask an owner to match the job in private.

## Set up the scan

Run these steps from `workflows`. Use the same shell as before.

```sh
export RUNNER_TEMP="$work"
bash scripts/install-scanners.sh skillspector
bash scripts/skillspector/apply-backport.sh
```

Find the path in **Scan tracked skills**. Start at the repo root.
Keep `SKILL.md` at the end. Leave out the quotes.

```sh
IFS= read -r -p 'Path to SKILL.md: ' file
python="$work/security-tools/bin/python"
```

To see what changed, [compare two commits](#compare-two-commits).
For a review hash, use the steps below.

## Check each alert

```sh
"$python" -I scripts/review-audit.py "$work" "$repo" "$sha" skill "$file" --scan
```

In private, check each alert in `$work/reports/skill.json`.
Read the whole skill and the scripts it calls.

If the scan has gaps, see `analysis_completeness.ledger_exceptions`.

- Check the path and case. Does the skill make the file as it runs?
- If the tool can't read the code, check the lines it lists.
  Fix bad code. For valid code, ask the tool owner for help in private.
- Fix each gap. Scan the new commit in a fresh folder.
  Stop if you're unsure what the code does.

Run this only if the scan has no gaps and all alerts are safe.

```sh
"$python" -I scripts/review-audit.py "$work" "$repo" "$sha" skill "$file"
```

Look for a file name and one hash in `skillspector`.
The hash covers the skill files, alerts, and scan status.

## Compare two commits

This mode gives no review hash.
The skill must have the same path at both commits. For a new or moved
skill, [check each alert](#check-each-alert) on the PR commit.

[Set up the scan](#set-up-the-scan) first. Use the full base commit ID
from the PR run. Run this in place of `--scan`.

```sh
IFS= read -r -p 'Base commit ID: ' base
[[ "$base" =~ ^[0-9a-f]{40}$ ]] || exit 1
git -C "$work/target" fetch --depth=1 origin "$base"
"$python" -I scripts/review-audit.py "$work" "$repo" "$sha" skill "$file" --compare "$base"
```

Keep `$work/comparison` private. It holds the base code and both reports.
If a scan fails or has gaps, fix the cause. Try again in a new folder.

Read `changes.json` with `base/skill.json` and `head/skill.json`.
Each number points to an alert in `issues`. Count from zero.

- `added` points to the PR scan. `removed` points to the base scan.
- Pairs list the base first, then the PR. The tool pairs exact matches first.
  For a line move, the tool needs a fingerprint and one match per side.
- One pair left for a rule and file counts as `changed`.
  If more than one match fits, the tool lists the alerts apart.

Check the steps near each alert, even for `unchanged` pairs.
