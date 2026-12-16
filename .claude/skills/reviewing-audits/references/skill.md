# Check a skill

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
   whole folder, including scripts. Check what the scan missed. If you
   cannot tell what the code does, stop. If the scan missed a file, fix that first.
4. If all alerts are safe, run the same check without `--scan`.

```sh
"$python" -I scripts/review-audit.py "$work" "$repo" "$sha" skill "$file"
```

You should see a file name and a `skillspector` list with one hash.
It covers the folder, the alerts, and what the scan checked.
