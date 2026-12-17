import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { repoRoot } from '../../../scripts/paths/repo.mts'
import { temporaryRepo } from '../../helpers/repo.mts'

const repo = 'example/private'
const file = '.github/workflows/check.yml'
const secret = 'private test text'
const hash = (s: string) => createHash('sha256').update(s).digest('hex')

async function fixture() {
  const { root } = await temporaryRepo()
  const target = path.join(root, 'target')
  const tools = path.join(root, 'scripts')
  const script = path.join(tools, 'review-audit.py')
  mkdirSync(tools)
  mkdirSync(path.join(root, '.config/security-tools'), { recursive: true })
  for (const name of ['scripts/review-audit.py', 'scripts/audit-baseline.py', '.config/security-tools/manifest.json']) {
    copyFileSync(path.join(repoRoot, name), path.join(root, name))
  }
  // Supply scanner output at the worker boundary, including private console data.
  writeFileSync(path.join(tools, 'scan-for-review.py'), `
import shutil, sys
from pathlib import Path
print("${secret}")
print("${secret}", file=sys.stderr)
reports = Path(sys.argv[1])
shutil.copytree(reports.parent / "fixture", reports, dirs_exist_ok=True)
`)
  mkdirSync(path.join(root, 'linters/bin'), { recursive: true })
  const pin = JSON.parse(readFileSync(path.join(root, '.config/security-tools/manifest.json'), 'utf8')).zizmor.version
  writeFileSync(path.join(root, 'linters/bin/zizmor'), `#!/bin/bash
work="$(dirname "$0")/../.."
if [[ "$*" == --version ]]; then
  printf 'zizmor %s\\n' "${pin}"
  exit 0
fi
if [[ "$*" != "--offline --no-config --no-ignores --min-severity medium --format json-v1 -- ${file}" ]]; then
  exit 2
fi
cat "$work/fixture/trigger.json"
if [[ -f "$work/fixture/status" ]]; then
  exit "$(cat "$work/fixture/status")"
fi
exit 14
`, { mode: 0o755 })
  mkdirSync(path.join(target, '.github/workflows'), { recursive: true })
  writeFileSync(path.join(target, file), secret)
  writeFileSync(path.join(target, 'CLAUDE.md'), secret)
  mkdirSync(path.join(target, 'demo'))
  writeFileSync(path.join(target, 'demo/SKILL.md'), secret)
  symlinkSync('check.yml', path.join(target, '.github/workflows/link.yml'))
  const git = (...args: string[]) => execFileSync('git', args, { cwd: target, encoding: 'utf8' })
  git('init', '-q')
  git('add', '.')
  git('-c', 'user.name=example', '-c', 'user.email=test@example.org', 'commit', '-qm', 'test', '--no-gpg-sign')
  const sha = git('rev-parse', 'HEAD').trim()
  function run(...args: string[]) {
    if (args[0] === 'trigger') {
      copyFileSync(path.join(repoRoot, 'scripts/scan-for-review.py'), path.join(tools, 'scan-for-review.py'))
    }
    const result = spawnSync('python3.12', ['-I', script, root, repo, sha, ...args], { encoding: 'utf8' })
    expect(result.stdout + result.stderr).not.toContain(secret)
    expect(result.stdout + result.stderr).not.toContain(repo)
    return result
  }
  function scan(...args: string[]) {
    const result = run(...args, '--scan')
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).not.toMatch(/[0-9a-f]{64}/)
  }
  return { root, target, run, scan }
}

test('only prints the trigger pair for the exact tracked workflow', async () => {
  const { root, target, run, scan } = await fixture()
  expect(run('trigger', file).status).not.toBe(0)
  const report = [{
    ident: 'dangerous-triggers',
    locations: [{
      symbolic: { kind: 'Primary', key: { Local: { verbatim_path: file } } },
    }],
  }]
  const scannerFixture = path.join(root, 'fixture/trigger.json')
  mkdirSync(path.dirname(scannerFixture))
  writeFileSync(scannerFixture, JSON.stringify(report))
  scan('trigger', file)
  const result = run('trigger', file)
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).toContain(hash(repo + '\0' + file))
  expect(result.stdout).toContain(hash(secret))
  const pinFile = path.join(root, '.config/security-tools/manifest.json')
  const pins = JSON.parse(readFileSync(pinFile, 'utf8'))
  writeFileSync(pinFile, JSON.stringify({ ...pins, zizmor: { ...pins.zizmor, version: '0.0.0' } }))
  expect(run('trigger', file).status).not.toBe(0)
  writeFileSync(pinFile, JSON.stringify(pins))
  for (const name of ['.github/workflows/link.yml', '../outside.yml', 'SKILL.md']) {
    expect(run('trigger', name).status).not.toBe(0)
  }
  writeFileSync(path.join(root, 'reports/trigger.json'), JSON.stringify([...report, ...report]))
  expect(run('trigger', file).status).not.toBe(0)
  writeFileSync(path.join(root, 'reports/trigger.json'), JSON.stringify(report))
  writeFileSync(path.join(target, file), 'different')
  expect(run('trigger', file).status).not.toBe(0)
})

test.each([
  [[]],
  [[{ ident: 'unrelated-rule' }]],
  [[{
    ident: 'dangerous-triggers',
    locations: [{
      symbolic: { kind: 'Primary', key: { Local: { verbatim_path: '.github/workflows/other.yml' } } },
    }],
  }]],
])('refuses a trigger scan without the requested finding (%j)', async (report) => {
  const { root, run } = await fixture()
  mkdirSync(path.join(root, 'fixture'))
  writeFileSync(path.join(root, 'fixture/trigger.json'), JSON.stringify(report))
  const result = run('trigger', file, '--scan')
  expect(result.status).not.toBe(0)
  expect(result.stdout).toBe('')
  expect(result.stderr).toContain('No dangerous-triggers finding')
})

test.each([0, 2])('rejects trigger findings paired with exit status %s', async status => {
  const { root, run } = await fixture()
  mkdirSync(path.join(root, 'fixture'))
  writeFileSync(path.join(root, 'fixture/trigger.json'), JSON.stringify([{
    ident: 'dangerous-triggers',
    locations: [{ symbolic: { kind: 'Primary', key: { Local: { verbatim_path: file } } } }],
  }]))
  writeFileSync(path.join(root, 'fixture/status'), String(status))
  const result = run('trigger', file, '--scan')
  expect(result.status).not.toBe(0)
  expect(result.stdout).toBe('')
})

test('only offers a skill hash for a complete report with alerts', async () => {
  const { root, run, scan } = await fixture()
  const name = 'demo/SKILL.md'
  mkdirSync(path.join(root, 'fixture'))
  const pins = JSON.parse(readFileSync(path.join(repoRoot, '.config/security-tools/manifest.json'), 'utf8'))
  const data = {
    skill: { origin: { source: './demo' } },
    metadata: { skillspector_version: pins.skillspector.version },
    execution_successful: true,
    issues: [{ category: 'example', severity: 'high', finding: secret, match_fingerprint: null, occurrences: [] }],
    analysis_completeness: { execution_successful: true, is_complete: true, status: 'complete', limitations: [] },
  }
  writeFileSync(path.join(root, 'fixture/skill.json'), JSON.stringify(data))
  scan('skill', name)
  const result = run('skill', name)
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).toContain(hash(repo) + '.json')
  expect(result.stdout).toContain('"skillspector"')
  const report = path.join(root, 'reports/skill.json')
  for (const change of [
    { execution_successful: false }, { issues: [] }, { metadata: {} },
    { analysis_completeness: { ...data.analysis_completeness, is_complete: false } },
    { issues: [...data.issues, ...data.issues] },
  ]) {
    writeFileSync(report, JSON.stringify({ ...data, ...change }))
    const rejected = run('skill', name)
    expect(rejected.status).not.toBe(0)
    expect(rejected.stdout).toBe('')
  }
})

test('keeps the AgentShield report private and rejects a changed file or bad report', async () => {
  const { root, run, scan } = await fixture()
  const folder = path.join(root, 'fixture/config')
  mkdirSync(folder, { recursive: true })
  const report = path.join(root, 'fixture/config.json')
  const finding = { file: 'CLAUDE.md', evidence: secret }
  writeFileSync(report, JSON.stringify({ summary: { totalFindings: 1, critical: 1 }, findings: [finding] }))
  writeFileSync(path.join(folder, 'CLAUDE.md'), secret)
  scan('claude')
  const result = run('claude')
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).toContain('"agentshield"')
  expect(result.stdout).toContain(hash(repo))
  writeFileSync(path.join(root, 'reports/config/CLAUDE.md'), 'changed')
  expect(run('claude').status).not.toBe(0)
  writeFileSync(path.join(root, 'reports/config.json'), '{')
  expect(run('claude').status).not.toBe(0)
})
