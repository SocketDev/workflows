import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, existsSync, mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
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
source = reports.parent / "fixture"
if reports.parent.name == "comparison":
    # Derive the side from the actual checkout, independently of the output path.
    source = reports.parent.parent / "fixture" / Path("demo/SKILL.md").read_text()
shutil.copytree(source, reports, dirs_exist_ok=True)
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
  function run(...args: string[]) {
    if (args[0] === 'trigger') {
      copyFileSync(path.join(repoRoot, 'scripts/scan-for-review.py'), path.join(tools, 'scan-for-review.py'))
    }
    const head = git('rev-parse', 'HEAD').trim()
    const result = spawnSync('python3.12', ['-I', script, root, repo, head, ...args], { encoding: 'utf8' })
    expect(result.stdout + result.stderr).not.toContain(secret)
    expect(result.stdout + result.stderr).not.toContain(repo)
    return result
  }
  function scan(...args: string[]) {
    const result = run(...args, '--scan')
    expect(result.status, result.stderr).toBe(0)
    expect(result.stdout).not.toMatch(/[0-9a-f]{64}/)
  }
  return { root, target, run, scan, git }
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

const alert = (id: string, match: string, line = 1) => ({
  id, category: 'example', severity: 'HIGH', finding: secret, match_fingerprint: match,
  location: { file: 'SKILL.md', start_line: line },
  occurrences: [{ file: 'SKILL.md', start_line: line }],
})

async function comparison(baseIssues: unknown[], headIssues: unknown[]) {
  const { root, target, git, run } = await fixture()
  const pins = JSON.parse(readFileSync(path.join(root, '.config/security-tools/manifest.json'), 'utf8'))
  const manifest = 'demo/SKILL.md'
  function commit(side: string, issues: unknown[]) {
    writeFileSync(path.join(target, manifest), side)
    git('add', manifest)
    git('-c', 'user.name=example', '-c', 'user.email=test@example.org', 'commit', '-qm', side, '--no-gpg-sign')
    const dir = path.join(root, 'fixture', side)
    mkdirSync(dir, { recursive: true })
    writeFileSync(path.join(dir, 'skill.json'), JSON.stringify({
      skill: { origin: { source: './demo' } },
      metadata: { skillspector_version: pins.skillspector.version },
      execution_successful: true, issues,
      analysis_completeness: { execution_successful: true, is_complete: true },
    }))
    return git('rev-parse', 'HEAD').trim()
  }
  const base = commit('base', baseIssues)
  const head = commit('head', headIssues)
  const compare = () => run('skill', manifest, '--compare', base)
  const changes = path.join(root, 'comparison/changes.json')
  return { root, base, head, compare, changes, run, git }
}

test('pairs exact matches before changes and keeps the comparison out of the exception path', async () => {
  const { root, base, head, compare, changes, run, git } = await comparison(
    [alert('a', 'old'), alert('a', 'same', 6), alert('b', 'gone'), alert('a', 'same')],
    [alert('a', 'same', 9), alert('a', 'new'), alert('c', 'fresh'), alert('a', 'same')],
  )
  const result = compare()
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).toContain('1 added, 1 removed, 1 changed, 2 unchanged')
  expect(JSON.parse(readFileSync(changes, 'utf8'))).toEqual({
    base, head, added: [2], removed: [2], changed: [[0, 1]], unchanged: [[1, 0], [3, 3]],
  })
  expect(git('rev-parse', 'HEAD').trim()).toBe(head)
  expect(existsSync(path.join(root, 'reports'))).toBe(false)
  expect(run('skill', 'demo/SKILL.md').status).not.toBe(0)
  expect(compare().status).not.toBe(0)
})

test.each([
  [[], [], '0 added, 0 removed, 0 changed, 0 unchanged'],
  [[alert('a', 'old')], [], '0 added, 1 removed, 0 changed, 0 unchanged'],
  [[], [alert('a', 'new')], '1 added, 0 removed, 0 changed, 0 unchanged'],
  [[alert('a', 'a'), alert('a', 'b')], [alert('a', 'c')], '1 added, 2 removed, 0 changed, 0 unchanged'],
])('compares complete scans without guessing ambiguous pairs (%#)', async (before, after, expected) => {
  const { compare } = await comparison(before, after)
  expect(compare().stdout).toContain(expected)
})

test('preserves exact locations and refuses to guess between repeated moves', async () => {
  const { compare, changes } = await comparison(
    [alert('a', 'same'), alert('a', 'same', 9), alert('b', 'same'), alert('b', 'same', 2)],
    [alert('a', 'same', 9), alert('b', 'same', 3)],
  )
  const result = compare()
  expect(result.status, result.stderr).toBe(0)
  expect(JSON.parse(readFileSync(changes, 'utf8'))).toMatchObject({
    added: [1], removed: [0, 2, 3], unchanged: [[1, 0]], changed: [],
  })
})

test('ignores per-run IDs but catches changes in severity, evidence and occurrence count', async () => {
  const noMatch = { ...alert('a', 'same'), match_fingerprint: null }
  const repeated = alert('b', 'same')
  const warning = alert('c', 'same')
  const { compare, changes } = await comparison(
    [{ ...noMatch, finding_id: 'first' }, repeated, warning, { ...noMatch, id: 'd' }],
    [
      { ...noMatch, finding_id: 'second' },
      { ...repeated, occurrences: [...repeated.occurrences, { file: 'SKILL.md', start_line: 4 }] },
      { ...warning, severity: 'CRITICAL' },
      { ...noMatch, id: 'd', finding: 'new' },
    ],
  )
  const result = compare()
  expect(result.status, result.stderr).toBe(0)
  expect(JSON.parse(readFileSync(changes, 'utf8'))).toMatchObject({
    added: [], removed: [], unchanged: [[0, 0]], changed: [[1, 1], [2, 2], [3, 3]],
  })
})

test.each([
  { match_fingerprint: [] }, { match_fingerprint: null, occurrences: null },
  { occurrences: [{ file: null, start_line: 1 }] }, { severity: null }, { finding: {} },
])('rejects malformed evidence without printing it or publishing a delta (%#)', async invalid => {
  const { compare, changes } = await comparison([], [{ ...alert('a', 'same'), ...invalid }])
  const result = compare()
  expect(result.status).not.toBe(0)
  expect(result.stdout).toBe('')
  expect(result.stderr).not.toContain('Traceback')
  expect(existsSync(changes)).toBe(false)
})

test('explains when a skill has no base copy before starting a scan', async () => {
  const { root, target, git, run } = await fixture()
  const base = git('rev-parse', 'HEAD').trim()
  const manifest = 'new/SKILL.md'
  mkdirSync(path.join(target, 'new'))
  writeFileSync(path.join(target, manifest), secret)
  git('add', manifest)
  git('-c', 'user.name=example', '-c', 'user.email=test@example.org', 'commit', '-qm', 'new', '--no-gpg-sign')
  const result = run('skill', manifest, '--compare', base)
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('missing from the base')
  expect(existsSync(path.join(root, 'comparison'))).toBe(false)
})

test.each(['base', 'head'])('stops at incomplete %s coverage without publishing a delta', async side => {
  const { root, compare, changes } = await comparison([], [])
  const file = path.join(root, 'fixture', side, 'skill.json')
  const report = JSON.parse(readFileSync(file, 'utf8'))
  report.analysis_completeness.is_complete = false
  writeFileSync(file, JSON.stringify(report))
  const result = compare()
  expect(result.status).not.toBe(0)
  expect(result.stderr).toContain('Checking ' + side)
  expect(result.stderr).toContain('missed part')
  expect(existsSync(changes)).toBe(false)
})

test('requires a local base commit and a separate skill comparison', async () => {
  const { run, root } = await fixture()
  for (const args of [
    ['skill', 'demo/SKILL.md', '--compare', '--help'],
    ['skill', 'demo/SKILL.md', '--compare', 'HEAD'],
    ['skill', 'demo/SKILL.md', '--compare', '0'.repeat(40)],
    ['skill', 'demo/SKILL.md', '--compare', 'a'.repeat(40), '--scan'],
    ['claude', '--compare', 'a'.repeat(40)],
  ]) {
    expect(run(...args).status).not.toBe(0)
  }
  expect(existsSync(path.join(root, 'comparison'))).toBe(false)
})
