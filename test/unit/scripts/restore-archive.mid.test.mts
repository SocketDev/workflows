import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { describe, expect, test } from 'vitest'
import { repoPaths, repoRoot } from '../../../scripts/paths/repo.mts'
import { temporaryRepo } from '../../helpers/repo.mts'

const patch = 'scripts/skillspector/reuse-text-views.patch'
const { manifest: repoManifest, locks: repoLocks } = repoPaths()
const tools = JSON.parse(readFileSync(repoManifest, 'utf8'))

function sha(bytes: Buffer | string) {
  return createHash('sha256').update(bytes).digest('hex')
}

test.each([
  ['skillspector', 'skillspector.txt'],
  ['ecc-agentshield', 'agentshield/package-lock.json'],
])('the GHCR pin matches the current %s lock', (tool, lock) => {
  const pin = tools[tool].archive
  if (tool === 'skillspector') {
    expect(pin.patchSha256).toBe(sha(readFileSync(path.join(repoRoot, patch))))
  }
  expect(pin.lockSha256).toBe(sha(readFileSync(path.join(repoLocks, lock))))
})

test.each([
  ['missing archive', undefined, 'archive'],
  ['missing lock hash', {}, 'lockSha256'],
  ['bad lock hash', { lockSha256: 'bad' }, 'lockSha256'],
  ['missing archive hash', { lockSha256: sha('lock') }, 'archiveSha256'],
  ['bad archive hash', { lockSha256: sha('lock'), archiveSha256: 'bad' }, 'archiveSha256'],
] as const)('identifies the %s before fetching AgentShield', async (_, archive, field) => {
  const { root, agentshield, manifest } = await temporaryRepo()
  mkdirSync(agentshield, { recursive: true })
  writeFileSync(path.join(agentshield, 'package-lock.json'), 'lock')
  writeFileSync(manifest, JSON.stringify({ 'ecc-agentshield': { archive } }))
  const script = path.join(repoRoot, 'scripts/archive-pin.sh')
  const result = spawnSync('bash', ['-ec', 'source "$1"; archive_pin agentshield', 'test', script], {
    cwd: root, encoding: 'utf8',
  })
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('ecc-agentshield')
  expect(result.stderr).toContain(field)
  expect(result.stderr).toContain('.config/security-tools/manifest.json')
})

test('a new PyPI lock retires the bulk build', async () => {
  const { root, locks, manifest } = await temporaryRepo()
  mkdirSync(locks, { recursive: true })
  const select = path.join(repoRoot, 'scripts/zizmor/select.sh')
  const env = path.join(root, 'env')
  const lock = path.join(locks, 'zizmor.txt')
  const pinData = tools.zizmor.archive
  writeFileSync(manifest, JSON.stringify({
    zizmor: { archive: { ...pinData, lockSha256: sha('old lock') } },
  }))
  writeFileSync(lock, 'old lock')
  function selected() {
    writeFileSync(env, '')
    execFileSync('bash', [select], { cwd: root, env: { PATH: process.env.PATH, GITHUB_OUTPUT: env } })
    return readFileSync(env, 'utf8')
  }
  expect(selected()).toBe(`sha=${pinData.archiveSha256}\n`)
  writeFileSync(lock, readFileSync(path.join(repoRoot, '.config/security-tools/zizmor.txt')))
  expect(selected()).toBe('')
})

describe.each(['skillspector', 'zizmor', 'agentshield'])('%s', (tool) => {
  test.each(['verified', 'forbidden', 'missing', 'corrupt', ...(tool === 'skillspector' ? ['changed-patch'] : [])])(
    'restores a %s archive',
    async (scenario) => {
      const { root, locks, agentshield, manifest } = await temporaryRepo()
      mkdirSync(locks, { recursive: true })
      const temp = path.join(root, 'runner')
      mkdirSync(temp)
      const blob = path.join(root, 'fixture.tar')
      const bin = path.join(temp, 'bulk')
      const zizmor = path.join(bin, 'zizmor')
      if (tool === 'zizmor') {
        writeFileSync(path.join(root, tool), 'bulk', { mode: 0o755 })
        execFileSync('tar', ['-czf', blob, '-C', root, tool])
      } else if (tool === 'agentshield') {
        mkdirSync(agentshield)
        mkdirSync(path.join(root, 'node_modules/.bin'), { recursive: true })
        writeFileSync(path.join(root, 'node_modules/.bin/agentshield'), 'scan', { mode: 0o755 })
        execFileSync('tar', ['-czf', blob, '-C', root, 'node_modules'])
      } else {
        mkdirSync(path.dirname(path.join(root, patch)), { recursive: true })
        writeFileSync(path.join(root, patch), scenario === 'changed-patch' ? 'edited' : 'patch')
        writeFileSync(path.join(root, 'marker.py'), 'verified = True\n')
        execFileSync('tar', ['--zstd', '-cf', blob, '-C', root, 'marker.py'])
      }
      const lock = tool === 'agentshield'
        ? path.join(agentshield, 'package-lock.json')
        : path.join(locks, `${tool}.txt`)
      writeFileSync(lock, 'wheel lock')
      const key = tool === 'agentshield' ? 'ecc-agentshield' : tool
      writeFileSync(manifest, JSON.stringify({
        [key]: {
          archive: {
            lockSha256: sha('wheel lock'),
            patchSha256: sha('patch'),
            archiveSha256: sha(readFileSync(blob)),
          },
        },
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
          GITHUB_OUTPUT: output,
        },
      })
      expect(result.status, result.stderr).toBe(scenario === 'corrupt' || scenario === 'changed-patch' ? 1 : 0)
      const verified = scenario === 'verified'
      expect(readFileSync(output, 'utf8')).toBe(
        verified && tool !== 'skillspector' ? `${tool}=true\n` : '',
      )
      if (tool === 'agentshield') {
        expect(existsSync(path.join(agentshield, 'node_modules/.bin/agentshield'))).toBe(verified)
        return
      }
      if (tool === 'zizmor') {
        expect(existsSync(zizmor)).toBe(scenario === 'verified')
        if (scenario === 'verified') {
          expect(readFileSync(zizmor, 'utf8')).toBe('bulk')
          expect(readFileSync(path.join(root, 'path'), 'utf8')).toBe(bin + '\n')
        }
        return
      }
      const archive = path.join(temp, 'skillspector.tar.zst')
      expect(existsSync(archive)).toBe(verified)
      if (verified) expect(readFileSync(archive)).toEqual(readFileSync(blob))
    },
  )
})

test.each(['cold', 'warm', 'missing', 'corrupt'])(
  'uses one anonymous pull token for uncached wheels (%s)',
  async (mode) => {
    const { root, locks, manifest } = await temporaryRepo()
    const temp = path.join(root, 'temp')
    const wheels = path.join(temp, 'linter-wheels')
    mkdirSync(locks, { recursive: true })
    mkdirSync(wheels, { recursive: true })
    const tools = ['jactionlint', 'zizmor']
    for (const tool of tools) {
      const name = `${tool}-1-py3-none-any.whl`
      writeFileSync(path.join(locks, `${tool}.txt`),
        `${tool}==1 --hash=sha256:${sha(tool)} # https://files.pythonhosted.org/packages/${name}\n`)
      if (mode === 'warm') writeFileSync(path.join(wheels, name), tool)
    }
    writeFileSync(manifest, JSON.stringify({
      zizmor: { archive: { lockSha256: sha('retired') } },
    }))
    writeFileSync(path.join(root, 'curl'), `#!/bin/bash
set -eu
echo "$*" >> calls
while [[ "$1" != -o ]]; do shift; done
out=$2
case "$*" in
  *https://ghcr.io/token*) echo '{"token":"fixture"}' > "$out" ;;
  *https://ghcr.io/v2/socketdev/workflows/security-tools/blobs/sha256:${sha('zizmor')})
    if [[ "$MODE" == missing ]]; then echo 404; exit 0; fi
    printf zizmor > "$out" ;;
  *https://ghcr.io/v2/socketdev/workflows/security-tools/blobs/sha256:${sha('jactionlint')})
    if [[ "$MODE" == corrupt ]]; then printf bad; else printf jactionlint; fi > "$out" ;;
  *) echo 400; exit 0 ;;
esac
echo 200
`, { mode: 0o755 })
    const run = spawnSync('bash', [path.join(repoRoot, 'scripts/restore-archive.sh'), ...tools], {
      cwd: root,
      encoding: 'utf8',
      env: {
        PATH: root + path.delimiter + process.env.PATH, MODE: mode,
        RUNNER_TEMP: temp,
      },
    })
    expect(run.status, run.stderr).toBe(mode === 'corrupt' ? 1 : 0)
    const calls = path.join(root, 'calls')
    if (mode === 'warm') {
      expect(existsSync(calls)).toBe(false)
    } else {
      const log = readFileSync(calls, 'utf8')
      const tokenRequest = log.split('\n').find(line => line.includes('https://ghcr.io/token'))!
      expect(tokenRequest).not.toMatch(/(?: -u |--user|Authorization:)/)
      expect(log.match(/scope=repository:socketdev\/workflows\/security-tools:pull/g)).toHaveLength(1)
      expect(log.match(/Authorization: Bearer fixture/g)).toHaveLength(2)
    }
    for (const tool of tools) {
      const file = path.join(wheels, `${tool}-1-py3-none-any.whl`)
      if ((mode === 'missing' && tool === 'zizmor') || (mode === 'corrupt' && tool === 'jactionlint')) {
        expect(existsSync(file)).toBe(false)
      } else {
        expect(readFileSync(file, 'utf8')).toBe(tool)
      }
    }
  },
)

test.each(['verified', 'missing', 'corrupt'])(
  'publishes only a planned, verified archive (%s)',
  async (mode) => {
    const { root, locks, manifest } = await temporaryRepo()
    mkdirSync(locks, { recursive: true })
    mkdirSync(path.join(locks, 'agentshield'))
    mkdirSync(path.dirname(path.join(root, patch)), { recursive: true })
    writeFileSync(path.join(root, patch), readFileSync(path.join(repoRoot, patch)))
    for (const name of ['skillspector.txt', 'zizmor.txt', 'jactionlint.txt', 'agentshield/package-lock.json']) {
      writeFileSync(path.join(locks, name), readFileSync(path.join(repoRoot, '.config/security-tools', name)))
    }
    writeFileSync(manifest, JSON.stringify({
      ...tools,
      'ecc-agentshield': {
        ...tools['ecc-agentshield'],
        archive: {
          lockSha256: sha(readFileSync(path.join(locks, 'agentshield/package-lock.json'))),
          archiveSha256: sha('agent'),
        },
      },
    }))
    writeFileSync(path.join(root, 'publish-agentshield'), '')
    writeFileSync(path.join(root, 'skillspector.tar.zst'), 'unplanned')
    if (mode !== 'missing') {
      writeFileSync(path.join(root, 'agentshield.tar.gz'), mode === 'verified' ? 'agent' : 'bad')
    }
    writeFileSync(path.join(root, 'oras'), `#!/bin/bash
if [[ "$1" == login ]]; then cat >/dev/null; exit 0; fi
echo "$*" >> "$RUNNER_TEMP/pushed"
`, { mode: 0o755 })
    const result = spawnSync('bash', [path.join(repoRoot, 'scripts/publish-archive.sh'), 'publish'], {
      cwd: root,
      encoding: 'utf8',
      env: {
        PATH: process.env.PATH, RUNNER_TEMP: root, GH_TOKEN: 'test',
        GITHUB_ACTOR: 'test', GITHUB_SERVER_URL: 'https://github.com',
        GITHUB_REPOSITORY: 'SocketDev/workflows',
      },
    })
    const pushed = path.join(root, 'pushed')
    if (mode !== 'verified') {
      expect(result.status).not.toBe(0)
      expect(existsSync(pushed)).toBe(false)
      return
    }
    expect(result.status, result.stderr).toBe(0)
    const lines = readFileSync(pushed, 'utf8').trim().split('\n')
    expect(lines).toHaveLength(1)
    expect(lines[0]).toContain(`ghcr.io/socketdev/workflows/security-tools:agentshield-${sha('agent')} agentshield.tar.gz:application/gzip`)
  },
)

test.each([true, false])('checks public access without a login (public=%s)', async (isPublic) => {
  const { root } = await temporaryRepo()
  writeFileSync(path.join(root, 'oras'), `#!/bin/bash
set -eu
echo "$*" > "$RUNNER_TEMP/request"
exit ${isPublic ? 0 : 1}
`, { mode: 0o755 })
  const result = spawnSync('bash', [path.join(repoRoot, 'scripts/publish-archive.sh'), 'check'], {
    cwd: repoRoot,
    encoding: 'utf8',
    env: { PATH: process.env.PATH, RUNNER_TEMP: root },
  })
  expect(readFileSync(path.join(root, 'request'), 'utf8')).toMatch(
    /^manifest fetch --descriptor ghcr\.io\/socketdev\/workflows\/security-tools:jactionlint-[a-f0-9]{64}\n$/,
  )
  expect(result.status, result.stderr).toBe(isPublic ? 0 : 1)
  if (!isPublic) expect(result.stdout).toContain('Change visibility')
})

test.each(['dependency', 'missing', 'duplicate', 'bad-hash'])(
  'validates the whole lock and selects the linter wheel (%s)',
  async mode => {
    const { root, locks } = await temporaryRepo()
    mkdirSync(locks, { recursive: true })
    const line = (tool: string, version = '1') =>
      `${tool}==${version} --hash=sha256:${sha(tool)} # https://files.pythonhosted.org/packages/${tool}-${version}-py3-none-any.whl`
    const pins = [line('dep')]
    if (mode !== 'missing') pins.push(line('jactionlint'))
    if (mode === 'duplicate') pins.push(line('jactionlint', '2'))
    if (mode === 'bad-hash') pins.push(line('other').replace(sha('other'), 'x'))
    writeFileSync(path.join(locks, 'jactionlint.txt'), pins.join('\n') + '\n')
    const result = spawnSync('python3.12', [
      '-I', '-B', '-S', path.join(repoRoot, 'scripts/scanner_wheels.py'), '--archive', 'jactionlint',
    ], { cwd: root, encoding: 'utf8' })
    if (mode === 'dependency') {
      expect(result.status, result.stderr).toBe(0)
      expect(result.stdout).toBe(`${sha('jactionlint')} https://files.pythonhosted.org/packages/jactionlint-1-py3-none-any.whl\n`)
    } else {
      expect(result.status).toBe(1)
      expect(result.stdout).toBe('')
    }
  },
)
