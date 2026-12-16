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
  mkdirSync(path.join(root, '.config'))
  for (const name of ['scripts/review-audit.py', 'scripts/audit-baseline.py', '.config/security-tools.json']) {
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
  const { target, run } = await fixture()
  const result = run('trigger', file)
  expect(result.status, result.stderr).toBe(0)
  expect(result.stdout).toContain(hash(repo + '\0' + file))
  expect(result.stdout).toContain(hash(secret))
  for (const name of ['.github/workflows/link.yml', '../outside.yml', 'SKILL.md']) {
    expect(run('trigger', name).status).not.toBe(0)
  }
  writeFileSync(path.join(target, file), 'different')
  expect(run('trigger', file).status).not.toBe(0)
})

test('only offers a skill hash for a complete report with alerts', async () => {
  const { root, run, scan } = await fixture()
  const name = 'demo/SKILL.md'
  mkdirSync(path.join(root, 'fixture'))
  const pins = JSON.parse(readFileSync(path.join(repoRoot, '.config/security-tools.json'), 'utf8'))
  const data = {
    skill: { origin: { source: './demo' } },
    metadata: { skillspector_version: pins.skillspector },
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
