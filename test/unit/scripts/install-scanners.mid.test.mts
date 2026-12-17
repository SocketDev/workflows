import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import {
  copyFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { repoRoot } from '../../../scripts/paths/repo.mts'
import { temporaryRepo } from '../../helpers/repo.mts'

test.each(['cold', 'warm'])(
  'installs pinned wheels with a %s cache',
  async (mode) => {
    const { root, locks } = await temporaryRepo()
    mkdirSync(locks, { recursive: true })
    const url = 'https://files.pythonhosted.org/packages/example.whl'
    writeFileSync(
      path.join(locks, 'skillspector.txt'),
      `skillspector==1 --hash=x # ${url}\n`,
    )
    if (mode !== 'cold') writeFileSync(path.join(root, 'skill-wheels-hit'), '')
    writeFileSync(
      path.join(root, 'curl'),
      `#!/bin/sh
echo "$@" >> "$RUNNER_TEMP/download"
`,
      { mode: 0o755 },
    )
    writeFileSync(
      path.join(root, 'python3.12'),
      `#!/bin/sh
case " $* " in
  *" --urls "*) echo "${url}" ;;
  *" install "*)
    echo "$@" >> "$RUNNER_TEMP/install"
    exit 0
    ;;
esac`,
      { mode: 0o755 },
    )
    const result = spawnSync(
      'bash',
      [path.join(repoRoot, 'scripts/install-scanners.sh'), 'skillspector'],
      {
        cwd: root,
        env: {
          PATH: root + ':' + process.env.PATH,
          RUNNER_TEMP: root,
        },
      },
    )
    expect(result.status).toBe(0)
    const installs = readFileSync(path.join(root, 'install'), 'utf8').trim()
    expect(installs.split('\n')).toHaveLength(1)
    expect(installs).toContain('--require-hashes')
    expect(installs).toContain('--no-index')
    const log = path.join(root, 'download')
    if (mode === 'warm') {
      expect(() => readFileSync(log)).toThrow()
    } else {
      expect(readFileSync(log, 'utf8')).toContain(url)
    }
  },
)

test.each(['native', 'dependency', 'layout', 'hash'])(
  'selects the safe linter install path for %s wheels',
  async (mode) => {
    const { root, locks } = await temporaryRepo()
    const wheels = path.join(root, 'linter-wheels')
    const bin = path.join(root, 'linters/bin')
    const name = 'jactionlint-1.0.0-py3-none-any.whl'
    const wheel = path.join(wheels, name)
    mkdirSync(locks, { recursive: true })
    mkdirSync(wheels)
    execFileSync('python3.12', [
      '-I',
      '-c',
      `
import sys, zipfile
with zipfile.ZipFile(sys.argv[1], 'w') as bundle:
    metadata = "Name: jactionlint\\nVersion: 1.0.0\\n"
    if sys.argv[2] == 'dependency':
        metadata += "Requires-Dist: example\\n"
    bundle.writestr('jactionlint-1.0.0.dist-info/METADATA', metadata)
    if sys.argv[2] != 'layout':
        bundle.writestr('jactionlint/bin/jactionlint', b'\\x7fELFfixture')
`,
      wheel,
      mode,
    ])
    const hash =
      mode === 'hash'
        ? '0'.repeat(64)
        : createHash('sha256').update(readFileSync(wheel)).digest('hex')
    writeFileSync(
      path.join(locks, 'jactionlint.txt'),
      `jactionlint==1.0.0 --hash=sha256:${hash} # https://files.pythonhosted.org/packages/${name}\n`,
    )
    mkdirSync(path.join(root, 'scripts'))
    copyFileSync(
      path.join(repoRoot, 'scripts/scanner_wheels.py'),
      path.join(root, 'scripts/scanner_wheels.py'),
    )
    writeFileSync(path.join(root, 'linter-wheels-hit'), '')
    // Run the real verifier. Record when the installer falls back to pip.
    const python = execFileSync(
      'python3.12',
      ['-c', 'import sys; print(sys.executable)'],
      { encoding: 'utf8' },
    ).trim()
    writeFileSync(
      path.join(root, 'python3.12'),
      `#!/bin/sh
if [ "$2" = -m ]; then
  echo "$*" >> "$RUNNER_TEMP/python-calls"
else
  exec "$REAL_PYTHON" "$@"
fi`,
      { mode: 0o755 },
    )
    const { status, stderr } = spawnSync(
      'bash',
      [path.join(repoRoot, 'scripts/install-scanners.sh'), 'jactionlint'],
      {
        cwd: root,
        encoding: 'utf8',
        env: {
          PATH: root + path.delimiter + process.env.PATH,
          RUNNER_TEMP: root,
          REAL_PYTHON: python,
        },
      },
    )
    const calls = path.join(root, 'python-calls')
    if (mode === 'native') {
      expect(status, stderr).toBe(0)
      expect(existsSync(calls)).toBe(false)
      expect(readFileSync(path.join(bin, 'jactionlint'), 'latin1')).toBe(
        '\x7fELFfixture',
      )
    } else {
      if (mode === 'hash') {
        expect(status).toBe(1)
        expect(stderr).toContain('checksum mismatch')
        expect(existsSync(calls)).toBe(false)
      } else {
        expect(status, stderr).toBe(0)
        expect(readFileSync(calls, 'utf8')).toContain('--require-hashes')
      }
      expect(existsSync(bin)).toBe(false)
    }
  },
)

test.each([
  'skillspector==1.*',
  'skillspector>=1',
  '--extra-index-url https://example.org',
])(
  'rejects an unpinned wheel requirement before download: %s',
  async (requirement) => {
    const { root, locks } = await temporaryRepo()
    mkdirSync(locks, { recursive: true })
    writeFileSync(
      path.join(locks, 'skillspector.txt'),
      `${requirement} --hash=sha256:${'a'.repeat(64)} # https://files.pythonhosted.org/packages/skillspector-1-py3-none-any.whl\n`,
    )
    const result = spawnSync(
      'python3.12',
      [
        '-I',
        '-B',
        '-S',
        path.join(repoRoot, 'scripts/scanner_wheels.py'),
        '--urls',
        'skillspector',
      ],
      { cwd: root, encoding: 'utf8' },
    )
    expect(result.status).toBe(1)
    expect(result.stdout).toBe('')
  },
)
