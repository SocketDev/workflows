import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { repoRoot } from '../../../../scripts/paths/repo.mts'
import { temporaryRepo } from '../../../helpers/repo.mts'

function sha(bytes: Buffer | string) {
  return createHash('sha256').update(bytes).digest('hex')
}

test('the GHCR pin matches the current SkillSpector wheel lock', () => {
  const locks = path.join(repoRoot, 'security-tools')
  const pin = JSON.parse(readFileSync(path.join(locks, 'skillspector-archive.json'), 'utf8'))
  expect(pin.lockSha256).toBe(sha(readFileSync(path.join(locks, 'skillspector.txt'))))
})

test.each(['verified', 'forbidden', 'missing', 'corrupt'])(
  'restores a %s archive',
  async (scenario) => {
    const { root, locks } = await temporaryRepo()
    mkdirSync(locks)
    const temp = path.join(root, 'runner')
    mkdirSync(temp)
    const blob = path.join(root, 'fixture.tar.zst')
    writeFileSync(path.join(root, 'marker.py'), 'verified = True\n')
    execFileSync('tar', ['--zstd', '-cf', blob, '-C', root, 'marker.py'])
    writeFileSync(path.join(locks, 'skillspector.txt'), 'wheel lock')
    writeFileSync(path.join(locks, 'skillspector-archive.json'), JSON.stringify({
      package: 'owner/scanner',
      lockSha256: sha('wheel lock'),
      archiveSha256: sha(readFileSync(blob)),
    }))
    if (scenario === 'corrupt') writeFileSync(blob, 'bad bytes')
    writeFileSync(path.join(root, 'curl'), `#!/bin/bash
while [[ $# -gt 0 ]]; do
  if [[ $1 == -o ]]; then out=$2; shift; fi
  if [[ $1 == https://ghcr.io/token ]]; then token=true; fi
  shift
done
if [[ $token == true ]]; then
  if [[ $SCENARIO == forbidden ]]; then echo 403; exit 0; fi
  echo '{"token":"fixture"}' > "$out"
elif [[ $SCENARIO == missing ]]; then echo 404; exit 0
else cp "$BLOB" "$out"
fi
echo 200
`, { mode: 0o755 })
    const output = path.join(root, 'output')
    writeFileSync(output, '')
    const result = spawnSync('bash', [path.join(repoRoot, 'scripts/skillspector/restore.sh')], {
      cwd: root,
      encoding: 'utf8',
      env: {
        PATH: root + path.delimiter + process.env.PATH,
        BLOB: blob, SCENARIO: scenario, RUNNER_TEMP: temp,
        GH_TOKEN: 'test', GITHUB_ACTOR: 'test', GITHUB_OUTPUT: output,
      },
    })
    expect(result.status, result.stderr).toBe(scenario === 'corrupt' ? 1 : 0)
    expect(readFileSync(output, 'utf8')).toBe(scenario === 'verified' ? 'ready=true\n' : '')
    if (scenario === 'verified') {
      const python = path.join(temp, 'security-tools/bin/python')
      execFileSync(python, ['-I', '-c', 'import marker; assert marker.verified'])
    }
  },
)
