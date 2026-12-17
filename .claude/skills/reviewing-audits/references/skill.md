# Check a skill

Check out SocketDev/workflows at the commit in this page’s URL.
Then [set up a clean copy](setup.md) of the repo the job checked.

Use Linux x64 with curl and pip for Python 3.12. This scan uses the same
local lists as the default job. If the job used live OSV checks, stop and
ask an owner to match those settings in private.

1. Set up the tool in the new folder. Run from `workflows`.

```sh
export RUNNER_TEMP="$work"
bash scripts/install-scanners.sh skillspector
bash scripts/skillspector/apply-backport.sh
```

2. At the prompt, paste the path from **Scan tracked skills**.
   Start at the repo root. Keep `SKILL.md` at the end. Leave off the quotes.

```sh
IFS= read -r -p 'Path to SKILL.md: ' file
python="$work/security-tools/bin/python"
"$python" -I scripts/review-audit.py "$work" "$repo" "$sha" skill "$file" --scan
```

3. Read `$work/reports/skill.json` in private. Check each alert against the
   whole folder, including scripts. If the scan is incomplete, open
   `analysis_completeness.ledger_exceptions` in the report to find what it missed.
   - For a bad file path, fix the path and scan again. If the skill makes
     the file when it runs, check whether the scanner mistook it for an input.
   - If the tool could not read some code, open the lines in the report. Fix
     any bad code. If the code is valid, ask a scanner maintainer to check it.
   - Keep the report and private files out of public issues. Scan again once
     the gaps are fixed. If you cannot tell what the code does, stop.
4. Once the scan is complete and all alerts are safe, run it again without `--scan`.

```sh
"$python" -I scripts/review-audit.py "$work" "$repo" "$sha" skill "$file"
```

You should see a file name and a `skillspector` list with one hash.
It covers the folder, the alerts, and what the scan checked.
