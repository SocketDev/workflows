import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { repoRoot } from '../../../scripts/paths/repo.mts'
import { temporaryRepo } from '../../helpers/repo.mts'

test.each(['hit', 'missing', 'denied', 'rate-limit', 'invalid', 'wrong-digest', 'changed-patch'])(
  'only schedules a build for a missing tag (%s)',
  async (mode) => {
    const { root } = await temporaryRepo()
    if (mode === 'changed-patch') {
      const patch = 'scripts/skillspector/reuse-text-views.patch'
      mkdirSync(path.dirname(path.join(root, patch)), { recursive: true })
      writeFileSync(path.join(root, patch), 'edited')
      for (const file of ['skillspector.txt', 'manifest.json']) {
        cpSync(path.join(repoRoot, '.config/security-tools', file), path.join(root, '.config/security-tools', file))
      }
    }
    const output = path.join(root, 'output')
    writeFileSync(output, '')
    // ORAS 1.4 exits 1 for both a missing tag and a registry error.
    writeFileSync(path.join(root, 'oras'), `#!/bin/bash
set -eu
if [[ "$1" == login ]]; then cat >/dev/null; exit 0; fi
tag=$3
sha=\${tag##*-}
if [[ "$tag" == *:agentshield-* ]]; then
  case "$MODE" in
    missing) echo "Error response from registry: $tag: not found" >&2; exit 1 ;;
    denied) echo "403 Forbidden" >&2; exit 1 ;;
    rate-limit) echo "429 Too Many Requests" >&2; exit 1 ;;
    invalid) echo '{}'; exit 0 ;;
    wrong-digest) sha=bad ;;
  esac
fi
echo '{"layers":[{"digest":"sha256:'"$sha"'"}]}'
`, { mode: 0o755 })
    writeFileSync(path.join(root, 'curl'), '#!/bin/sh\nexit 1\n', { mode: 0o755 })
    const result = spawnSync('bash', [path.join(repoRoot, 'scripts/publish-archive.sh'), 'plan'], {
      cwd: mode === 'changed-patch' ? root : repoRoot, encoding: 'utf8',
      env: {
        PATH: root + path.delimiter + process.env.PATH, RUNNER_TEMP: root, MODE: mode,
        GITHUB_ACTOR: 'test', GH_TOKEN: 'test', GITHUB_OUTPUT: output,
      },
    })
    if (mode === 'changed-patch') expect(result.stderr).toContain('Refresh the SkillSpector patch hash in .config/security-tools/manifest.json')
    const missing = mode === 'missing'
    expect(result.status, result.stderr).toBe(mode === 'hit' || missing ? 0 : 1)
    expect(existsSync(path.join(root, 'publish-agentshield'))).toBe(missing)
    expect(readFileSync(output, 'utf8')).toBe(missing ? 'changed=true\nagentshield=true\n' : '')
  },
)
