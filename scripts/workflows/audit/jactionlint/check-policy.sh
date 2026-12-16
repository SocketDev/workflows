#!/usr/bin/env bash
set -eo pipefail

export XDG_CACHE_HOME="$RUNNER_TEMP/policy-cache"
export PATH="$RUNNER_TEMP/linters/bin:$PATH"
printf '{}\n' > "$RUNNER_TEMP/jactionlint.yaml"
# Only downstream policy findings are advisory. A failed lookup or
# broken scanner must not look like a clean scan.
flags=(--min-severity=error)
if [[ "$GITHUB_REPOSITORY" == SocketDev/workflows ]]; then
  flags=(--strict-exit)
fi

# A workflow that gained or lost workflow_call can affect unchanged callers.
standalone_edits() {
  local file rev
  [[ "$LOOKUP_BASE" =~ ^[0-9a-f]{40}$ && -s "$changed" ]] || return 1
  # If every input changed, one online pass already covers the whole list.
  cmp -s "$changed" "$RUNNER_TEMP/lint-files" && return 1
  while IFS= read -r -d '' file; do
    [[ "$file" =~ ^\.github/workflows/[^/]+\.ya?ml$ && ! "$file" =~ /action\.ya?ml$ ]] || return 1
    for rev in "$LOOKUP_BASE" HEAD; do
      # Read each on key so a duplicate cannot hide workflow_call.
      git cat-file blob "$rev:$file" 2>/dev/null |
        yq -o=json '[to_entries[] | select(.key == "on") | .value]' - |
        jq -es '
          length == 1 and (.[0] | length == 1) and (.[0][0] |
            if type == "object" then keys elif type == "array" then . else [.] end |
            length > 0 and all(type == "string" and ascii_downcase != "workflow_call")
          )' >/dev/null || return 1
    done
  done < "$changed"
}

changed="$RUNNER_TEMP/changed-lint-files"
lookup_flags=(--online=strict --online-token-env=GH_TOKEN)
mode=(--no-online)
partial=false
if [[ "$ONLINE" != true ]]; then
  echo 'Workflow inputs are unchanged. Skipping GitHub lookups.'
elif standalone_edits; then
  echo 'Checking all files offline and looking up only the edited workflows.'
  partial=true
else
  mode=("${lookup_flags[@]}")
fi

check_policy() {
  # The child shell expands the arguments for each xargs batch.
  # shellcheck disable=SC2016
  xargs -0 sh -c '
    "$@" && exit 0
    status=$?
    if [ "$status" = 1 ] && [ "$GITHUB_REPOSITORY" != SocketDev/workflows ]; then
      echo "::warning::Review the jactionlint policy findings above."
      exit 0
    fi
    exit 255
  ' _ jactionlint \
    --config-file "$1" --no-ignores --show-doc-urls \
    --profile=default --shellcheck= "${flags[@]}" "${mode[@]}" -- || return 1
}

release_image() {
  [[ -f "$1" && ! -L "$1" ]] || return 1
  local image repo
  image=$(yq -r 'select(.runs.using == "docker") | .runs.image' "$1") || return 1
  repo=$(printf '%s' "$GITHUB_REPOSITORY" | LC_ALL=C tr '[:upper:]' '[:lower:]')
  [[ "$image" =~ ^docker://ghcr\.io/"$repo":[0-9]+\.[0-9]+\.[0-9]+$ ]] || return 1
  printf '%s' "${image#docker://}"
}

# Release tags can publish after the PR lands. Give each root action
# its own config for its exact versioned, same-repo GHCR image.
release_config="$RUNNER_TEMP/jactionlint-release-image.yaml"
other_files="$RUNNER_TEMP/lint-files-strict"
: > "$other_files"
while IFS= read -r -d '' file; do
  if [[ "$file" == action.yml || "$file" == action.yaml ]] && image=$(release_image "$file"); then
    cat > "$release_config" <<YAML
rules:
  unpinned-images:
    policies:
      "$image": tag-pin
YAML
    printf '%s\0' "$file" | check_policy "$release_config"
  else
    printf '%s\0' "$file" >> "$other_files"
  fi
done < "$RUNNER_TEMP/lint-files"
if [[ -s "$other_files" ]]; then
  check_policy "$RUNNER_TEMP/jactionlint.yaml" < "$other_files"
fi

# Keep the full offline policy pass, including rules that compare files.
if [[ "$partial" == true ]]; then
  mode=("${lookup_flags[@]}")
  check_policy "$RUNNER_TEMP/jactionlint.yaml" < "$changed"
fi
