import { execFileSync, spawnSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { copyFileSync, mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { repoRoot } from '../../../scripts/paths/repo.mts'
import { temporaryRepo } from '../../helpers/repo.mts'

test('only accepts exact AgentShield reports for the pinned repo and input', async () => {
  const { root } = await temporaryRepo()
  const script = path.join(root, 'audit-baseline.py')
  copyFileSync(path.join(repoRoot, 'scripts/audit-baseline.py'), script)
  const file = path.join(root, 'CLAUDE.md')
  writeFileSync(file, 'initial')
  const issue = { file: 'CLAUDE.md', evidence: 'private evidence' }
  const report = path.join(root, 'report')
  function save(count: number) {
    writeFileSync(report, JSON.stringify({
      summary: { totalFindings: count }, findings: Array(count).fill(issue),
    }))
  }
  save(1)
  const pins = execFileSync('python3.12', ['-I', '-c', [
    'import json, runpy',
    'from pathlib import Path',
    'policy = runpy.run_path("audit-baseline.py")',
    'print(json.dumps(list(policy["agent_reports"](Path("."), json.loads(Path("report").read_text())))))',
  ].join('\n')], { cwd: root, encoding: 'utf8' })
  const key = createHash('sha256').update('example/repo').digest('hex')
  mkdirSync(path.join(root, 'baselines'))
  writeFileSync(path.join(root, 'baselines', key + '.json'), JSON.stringify({ agentshield: JSON.parse(pins) }))
  function check(expected: number, repository = 'example/repo', code = 2) {
    const result = spawnSync('python3.12', ['-I', script, root, report, String(code)], {
      encoding: 'utf8', env: { PATH: process.env.PATH, GITHUB_REPOSITORY: repository },
    })
    expect(result.status).toBe(expected)
    expect(result.stdout + result.stderr).not.toContain(issue.evidence)
  }
  check(0)
  check(2, 'example/other')
  check(12, 'example/repo', 12)
  save(2)
  check(2)
  save(1)
  writeFileSync(file, 'changed')
  check(2)
  writeFileSync(report, 'invalid')
  check(1)
})

test('ignores advisory prompt-defense-missing criticals while blocking real critical findings', async () => {
  const { root } = await temporaryRepo()
  const script = path.join(root, 'audit-baseline.py')
  copyFileSync(path.join(repoRoot, 'scripts/audit-baseline.py'), script)
  writeFileSync(path.join(root, 'CLAUDE.md'), '@AGENTS.md\n')
  const report = path.join(root, 'report')

  function runWith(findings: Array<Record<string, unknown>>, critical: number) {
    writeFileSync(report, JSON.stringify({
      summary: { totalFindings: findings.length, critical },
      findings,
    }))
    return spawnSync('python3.12', ['-I', script, root, report, '2'], {
      encoding: 'utf8',
      env: { PATH: process.env.PATH, GITHUB_REPOSITORY: 'example/unbaselined' },
    })
  }

  const postureOnly = [
    {
      id: 'prompt-defense-missing-instruction-override-CLAUDE.md',
      severity: 'critical',
      category: 'injection',
      file: 'CLAUDE.md',
      evidence: 'sensitive-marker-1',
    },
    {
      id: 'prompt-defense-missing-data-leakage-CLAUDE.md',
      severity: 'critical',
      category: 'injection',
      file: 'CLAUDE.md',
      evidence: 'sensitive-marker-2',
    },
    {
      id: 'agents-claude-md-autorun-1',
      severity: 'high',
      category: 'agents',
      file: 'CLAUDE.md',
      evidence: 'sensitive-marker-3',
    },
  ]
  const passResult = runWith(postureOnly, 2)
  expect(passResult.status).toBe(0)
  expect(passResult.stdout + passResult.stderr).not.toContain('sensitive-marker')

  const realCritical = [
    ...postureOnly,
    {
      id: 'secrets-hardcoded-api-key',
      severity: 'critical',
      category: 'secrets',
      file: 'CLAUDE.md',
      evidence: 'sk_live_secret',
    },
  ]
  const blockReal = runWith(realCritical, 3)
  expect(blockReal.status).toBe(2)
  expect(blockReal.stdout + blockReal.stderr).not.toContain('sk_live_secret')

  const spoofedId = [
    {
      id: 'prompt-defense-missing-not-a-real-check-CLAUDE.md',
      severity: 'critical',
      category: 'injection',
      file: 'CLAUDE.md',
      evidence: 'spoofed',
    },
  ]
  expect(runWith(spoofedId, 1).status).toBe(2)

  const wrongFileSuffix = [
    {
      id: 'prompt-defense-missing-data-leakage-OTHER.md',
      severity: 'critical',
      category: 'injection',
      file: 'CLAUDE.md',
      evidence: 'wrong-suffix',
    },
  ]
  expect(runWith(wrongFileSuffix, 1).status).toBe(2)

  expect(runWith(postureOnly, 1).status).toBe(1)
})

test('skill pins cover supporting files, coverage and repeated findings', async () => {
  const { root } = await temporaryRepo()
  const script = path.join(repoRoot, 'scripts/audit-baseline.py')
  execFileSync('python3.12', ['-I', '-c', `
import runpy, subprocess, sys
from pathlib import Path
policy = runpy.run_path(sys.argv[1])
def commit(text):
    Path("skill/tool").write_text(text)
    subprocess.run(["git", "add", "skill"], check=True)
    subprocess.run(["git", "-c", "user.name=test", "-c", "user.email=test@example.org",
                    "commit", "--no-gpg-sign", "-m", "fixture"], check=True)
subprocess.run(["git", "init", "-q"], check=True)
Path("skill").mkdir()
Path("skill/SKILL.md").write_text("example")
commit("first")
issue = dict(category="rule", severity="high", finding="example", match_fingerprint=None, occurrences=[])
coverage = dict(execution_successful=True, is_complete=True, status="complete", limitations=[])
report = dict(execution_successful=True, analysis_completeness=coverage, issues=[issue])
def pin():
    return policy["skill_report"]("skill/SKILL.md", report)
initial = pin()
report["issues"].append(issue)
assert pin() != initial
report["issues"].pop()
coverage["status"] = "partial"
assert pin() != initial
coverage["status"] = "complete"
assert pin() == initial
commit("second")
assert pin() != initial
report["execution_successful"] = False
try:
    pin()
except ValueError:
    pass
else:
    raise AssertionError("accepted a scanner error")
`, script], { cwd: root, stdio: 'pipe' })
})
