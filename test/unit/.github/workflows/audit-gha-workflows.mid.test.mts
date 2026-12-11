import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { temporaryRepo } from '../../../helpers/repo.mts'
import { workflowStep } from '../../../helpers/workflow.mts'

test.each([
  ['.github/CODEOWNERS', { linters: '' }],
  ['.github/workflows/fixtures/metadata.yml', { linters: '' }],
  [
    'action.yml',
    {
      zizmor: 'true',
      linters: 'zizmor jactionlint',
    },
  ],
  [
    'components/builder/action.yaml',
    { zizmor: 'true', linters: 'zizmor jactionlint' },
  ],
  ['.github/workflows/actions.lock', { linters: 'jactionlint' }],
  ['nested/skill with spaces/SKILL.md', { skillspector: 'true', linters: '' }],
  ['CLAUDE.md', { agentshield: 'true', linters: '' }],
  ['packages/one/.claude/settings.json', { agentshield: 'true', linters: '' }],
  ['packages/two/mcp.json', { agentshield: 'true', linters: '' }],
])('selects only the required scanners for %s', async (filename, expected) => {
  const { root } = await temporaryRepo()
  const candidate = path.join(root, filename)
  mkdirSync(path.dirname(candidate), { recursive: true })
  writeFileSync(candidate, '')
  execFileSync('git', ['init', '-q'], { cwd: root })
  execFileSync('git', ['add', '--', filename], { cwd: root })
  const output = path.join(root, 'outputs')
  execFileSync(
    'bash',
    ['-eo', 'pipefail', '-c', workflowStep('Select scanners').run],
    {
      cwd: root,
      env: { PATH: process.env.PATH, GITHUB_OUTPUT: output, RUNNER_TEMP: root },
    },
  )
  const results = readFileSync(output, 'utf8')
    .trim()
    .split('\n')
    .map((line) => line.split('='))
  expect(Object.fromEntries(results)).toEqual(expected)
  for (const [tool, list] of [
    ['zizmor', 'audit-files'],
    ['linters', 'lint-files'],
    ['agentshield', 'claude-files'],
    ['skillspector', 'skill-files'],
  ]) {
    const selected = readFileSync(path.join(root, list), 'utf8')
    expect(selected).toBe(
      expected[tool as keyof typeof expected] ? filename + '\0' : '',
    )
  }
})

test.each([
  ['jactionlint', 'Check workflow syntax', 'lint-files'],
  ['zizmor', 'Audit workflow security', 'audit-files'],
])('%s stops after its first failed batch', async (tool, step, list) => {
  const { root } = await temporaryRepo()
  // Force two batches without creating an argument list larger than ARG_MAX.
  writeFileSync(
    path.join(root, 'xargs'),
    '#!/bin/sh\nexec /usr/bin/xargs -n 1 "$@"',
    {
      mode: 0o755,
    },
  )
  const stub = '#!/bin/sh\nprintf "%s\\n" "$@" >> "$RUNNER_TEMP/seen"\nexit 1'
  writeFileSync(path.join(root, tool), stub, { mode: 0o755 })
  writeFileSync(path.join(root, list), 'first action.yml\0second action.yml\0')
  const result = spawnSync('bash', ['-e', '-c', workflowStep(step).run], {
    cwd: root,
    env: {
      PATH: root + path.delimiter + process.env.PATH,
      RUNNER_TEMP: root,
      GH_TOKEN: 'fixture',
    },
  })
  expect(result.status).toBeGreaterThan(0)
  const seen = readFileSync(path.join(root, 'seen'), 'utf8').split('\n')
  expect(seen).toContain('first action.yml')
  expect(seen).not.toContain('second action.yml')
})

test('checks only links used by workflow scanners', async () => {
  const { root } = await temporaryRepo()
  const repo = path.join(root, 'repo')
  mkdirSync(path.join(repo, 'actions'), { recursive: true })
  execFileSync('git', ['init', '-q'], { cwd: repo })
  writeFileSync(path.join(repo, 'manifest.yml'), 'name: example')
  writeFileSync(path.join(root, 'outside'), 'external fixture')
  symlinkSync('../manifest.yml', path.join(repo, 'actions/action.yml'))
  symlinkSync('../outside', path.join(repo, 'unrelated'))
  execFileSync('git', ['add', '.'], { cwd: repo })
  writeFileSync(path.join(root, 'lint-files'), 'actions/action.yml\0')
  function check() {
    return spawnSync(
      'bash',
      ['-e', '-c', workflowStep('Check workflow input paths').run],
      { cwd: repo, env: { ...process.env, RUNNER_TEMP: root } },
    )
  }
  expect(check().status).toBe(0)
  symlinkSync('../outside', path.join(repo, 'zizmor.yml'))
  const external = check()
  expect(external.status).toBeGreaterThan(0)
  expect(external.stderr.toString()).toContain('Expected a tracked')
})

test('reads the Node archive and checksum from the trusted checkout', async () => {
  const { root } = await temporaryRepo()
  mkdirSync(path.join(root, '.config'))
  const pin = path.join(root, '.config/node-linux-x64.sha256')
  const output = path.join(root, 'env')
  const run = () =>
    spawnSync(
      '/bin/bash',
      ['-e', '-c', workflowStep('Read the pinned Node.js release').run],
      {
        cwd: root,
        env: { GITHUB_ENV: output, PATH: root },
      },
    )
  const archive = 'node-v26.15.0-linux-x64.tar.xz'
  writeFileSync(pin, `bad  ${archive}\n`)
  expect(run().status).not.toBe(0)
  const hash = 'b'.repeat(64)
  writeFileSync(pin, `${hash}  ${archive}\n`)
  expect(run().status).toBe(0)
  expect(readFileSync(output, 'utf8')).toBe(
    `NODE_ARCHIVE=${archive}\nNODE_SHA256=${hash}\n`,
  )
})
