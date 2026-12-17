#!/usr/bin/env bash
set -euo pipefail

if [[ "$1" == skillspector ]]; then
  group=skill-wheels
  venv="$RUNNER_TEMP/security-tools"
else
  group=linter-wheels
  venv="$RUNNER_TEMP/linters"
fi
wheels="$RUNNER_TEMP/$group"
requirements=()
for tool in "$@"; do
  requirements+=(-r ".config/security-tools/$tool.txt")
done

# Validate the complete lock before curl or pip can act on any entry.
urls_text=$(python3.12 -I -B -S scripts/scanner_wheels.py --urls "$@")
urls=()
if [[ "$group" == linter-wheels || ! -f "$RUNNER_TEMP/$group-hit" ]]; then
  while IFS= read -r url; do
    [[ -f "$wheels/${url##*/}" ]] || urls+=("$url")
  done <<< "$urls_text"
fi
if (( ${#urls[@]} )); then
  mkdir -p "$wheels"
  curl --fail-early -fsS --retry 2 --proto '=https' --globoff \
    --parallel --parallel-max 8 --output-dir "$wheels" \
    --remote-name-all -- "${urls[@]}"
fi

if [[ "$group" == linter-wheels ]]; then
  if python3.12 -I -B -S scripts/scanner_wheels.py "$wheels" "$venv/bin" "$@"; then
    exit 0
  else
    status=$?
    # Only an unsupported wheel layout selects pip. A hash mismatch is fatal.
    if [[ "$status" != 3 ]]; then exit "$status"; fi
  fi
fi

python3.12 -I -m venv --without-pip "$venv"
python3.12 -I -m pip --isolated --python "$venv" install --only-binary=:all: \
  --no-index --find-links "$wheels" --require-hashes \
  --no-compile --disable-pip-version-check "${requirements[@]}"
