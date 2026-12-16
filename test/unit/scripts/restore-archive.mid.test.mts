import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, test } from 'vitest'
import { repoRoot } from '../../../scripts/paths/repo.mts'
import { temporaryRepo } from '../../helpers/repo.mts'

function sha(bytes: Buffer | string) {
  return createHash('sha256').update(bytes).digest('hex')
}

test('the GHCR pin matches the current SkillSpector wheel lock', () => {
  const locks = path.join(repoRoot, 'security-tools')
  const pin = JSON.parse(readFileSync(path.join(locks, 'skillspector-archive.json'), 'utf8'))
  expect(pin.lockSha256).toBe(sha(readFileSync(path.join(locks, 'skillspector.txt'))))
})

test('a new PyPI lock retires the bulk build', async () => {
  const { root, locks } = await temporaryRepo()
  mkdirSync(locks)
  const pin = 'zizmor-archive.json'
  const select = path.join(repoRoot, 'scripts/zizmor/select.sh')
  const env = path.join(root, 'env')
  const lock = path.join(locks, 'zizmor.txt')
  const original = readFileSync(path.join(repoRoot, 'security-tools', pin))
  const pinData = JSON.parse(original.toString())
  writeFileSync(path.join(locks, pin), JSON.stringify({ ...pinData, lockSha256: sha('old lock') }))
  writeFileSync(lock, 'old lock')
  function selected() {
    writeFileSync(env, '')
    execFileSync('bash', [select], { cwd: root, env: { PATH: process.env.PATH, GITHUB_OUTPUT: env } })
    return readFileSync(env, 'utf8')
  }
  expect(selected()).toBe(`sha=${pinData.archiveSha256}\n`)
  writeFileSync(lock, 'new wheel lock')
  expect(selected()).toBe('')
})

describe.each(['skillspector', 'zizmor'])('%s', (tool) => {
  test.each(['verified', 'forbidden', 'missing', 'corrupt'])(
    'restores a %s archive',
    async (scenario) => {
      const { root, locks } = await temporaryRepo()
      mkdirSync(locks)
      const temp = path.join(root, 'runner')
      mkdirSync(temp)
      const blob = path.join(root, 'fixture.tar')
      const bin = path.join(temp, 'bulk')
      const zizmor = path.join(bin, 'zizmor')
      if (tool === 'zizmor') {
        writeFileSync(path.join(root, tool), 'bulk', { mode: 0o755 })
        execFileSync('tar', ['-czf', blob, '-C', root, tool])
      } else {
        writeFileSync(path.join(root, 'marker.py'), 'verified = True\n')
        execFileSync('tar', ['--zstd', '-cf', blob, '-C', root, 'marker.py'])
      }
      writeFileSync(path.join(locks, `${tool}.txt`), 'wheel lock')
      writeFileSync(path.join(locks, `${tool}-archive.json`), JSON.stringify({
        package: `socketdev/workflows/${tool}`,
        commit: 'a'.repeat(40),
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
      const result = spawnSync('bash', [path.join(repoRoot, 'scripts/restore-archive.sh'), tool], {
        cwd: root,
        encoding: 'utf8',
        env: {
          PATH: root + path.delimiter + process.env.PATH,
          BLOB: blob, SCENARIO: scenario, RUNNER_TEMP: temp,
          GITHUB_PATH: path.join(root, 'path'),
          GH_TOKEN: 'test', GITHUB_ACTOR: 'test', GITHUB_OUTPUT: output,
        },
      })
      expect(result.status, result.stderr).toBe(scenario === 'corrupt' ? 1 : 0)
      expect(readFileSync(output, 'utf8')).toBe(scenario === 'verified' ? 'ready=true\n' : '')
      if (tool === 'zizmor') {
        expect(existsSync(zizmor)).toBe(scenario === 'verified')
        if (scenario === 'verified') {
          expect(readFileSync(zizmor, 'utf8')).toBe('bulk')
          expect(readFileSync(path.join(root, 'path'), 'utf8')).toBe(bin + '\n')
        }
        return
      }
      if (scenario === 'verified') {
        const python = path.join(temp, 'security-tools/bin/python')
        execFileSync(python, ['-I', '-c', 'import marker; assert marker.verified'])
      }
    },
  )
})
