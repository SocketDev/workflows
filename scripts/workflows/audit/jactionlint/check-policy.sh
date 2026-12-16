#!/usr/bin/env bash
set -eo pipefail

export PATH="$RUNNER_TEMP/linters/bin:$PATH"
printf '{}\n' > "$RUNNER_TEMP/jactionlint.yaml"
# Only downstream policy findings are advisory. A failed lookup or
# broken scanner must not look like a clean scan.
flags=(--min-severity=error)
if [[ "$GITHUB_REPOSITORY" == SocketDev/workflows ]]; then
  flags=(--strict-exit)
fi
if [[ "$ONLINE" == true ]]; then
  flags+=(--online=strict --online-token-env=GH_TOKEN)
else
  echo 'Workflow inputs are unchanged. Skipping GitHub lookups.'
  flags+=(--no-online)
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
    --config-file "$1" --no-ignores \
    --profile=default --shellcheck= "${flags[@]}" --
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
