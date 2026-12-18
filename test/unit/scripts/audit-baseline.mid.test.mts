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
  const issue = {
    file: 'CLAUDE.md',
    id: 'prompt-defense-missing-instruction-override-CLAUDE.md',
    severity: 'critical',
    evidence: 'private evidence',
  }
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
    return result
  }
  expect(check(0).stderr).toBe('')
  expect(check(2, 'example/other').stderr).toContain('Missing prompt defense (instruction-override)')
  check(12, 'example/repo', 12)
  const secondFile = 'private-file.md'
  writeFileSync(path.join(root, secondFile), 'second')
  writeFileSync(report, JSON.stringify({
    summary: { totalFindings: 2 },
    findings: [issue, {
      file: secondFile,
      id: `prompt-defense-missing-data-leakage-${secondFile}`,
      severity: 'critical',
      line: 17,
      evidence: issue.evidence,
    }],
  }))
  const blocked = check(2)
  expect(blocked.stderr).toContain('Missing prompt defense (data-leakage) in a projected Claude input at line 17')
  expect(blocked.stderr).toContain('Critical alerts in those files: 1.')
  expect(blocked.stderr).not.toContain('instruction-override')
  expect(blocked.stdout + blocked.stderr).not.toContain(secondFile)
  save(2)
  check(2)
  save(1)
  writeFileSync(file, 'changed')
  check(2)
  writeFileSync(report, 'invalid')
  check(1)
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
