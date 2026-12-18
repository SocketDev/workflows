import { execFileSync, spawnSync } from 'node:child_process'
import { mkdirSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { parse } from 'yaml'
import { repoRoot } from '../../../../scripts/paths/repo.mts'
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
      online: 'true',
    },
  ],
  [
    'components/builder/action.yaml',
    { zizmor: 'true', linters: 'zizmor jactionlint', online: 'true' },
  ],
  ['.github/workflows/actions.lock', { linters: 'jactionlint', online: 'true' }],
  ['nested/skill with spaces/SKILL.md', { linters: '' }],
  ['CLAUDE.md', { agentshield: 'true', linters: '' }],
  ['packages/one/.claude/settings.json', { agentshield: 'true', linters: '' }],
  ['plugins/one/hooks/hooks.json', { agentshield: 'true', linters: '' }],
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
  ]) {
    const selected = readFileSync(path.join(root, list), 'utf8')
    expect(selected).toBe(
      expected[tool as keyof typeof expected] ? filename + '\0' : '',
    )
  }
})

test.each([
  ['SocketDev/consumer', 'src/app.mts', undefined],
  ['SocketDev/consumer', 'src/app.mts', undefined, 'unrelated'],
  ['SocketDev/consumer', 'src/app.mts', 'true', '.github/workflows/build.yml'],
  ['SocketDev/consumer', 'src/app.mts', 'true', '.github/workflows/actions.lock'],
  ['SocketDev/consumer', 'src/app.mts', 'true', '.github/dependabot.yml'],
  ['SocketDev/consumer', 'src/app.mts', 'true', 'tools/setup/action.yaml'],
  ['SocketDev/consumer', '.github/workflows/build.yml', 'true'],
  ['SocketDev/consumer', 'tools/setup/action.yaml', 'true'],
  ['SocketDev/consumer', '.github/workflows/actions.lock', 'true'],
  ['SocketDev/consumer', '.github/dependabot.yml', 'true'],
  ['SocketDev/workflows', 'src/app.mts', 'true'],
] as const)('in %s a change to %s sets online lookups to %s (#%#)', async (repo, changed, online, link) => {
  const { root } = await temporaryRepo()
  const env = {
    PATH: process.env.PATH,
    GIT_CONFIG_GLOBAL: '/dev/null',
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_AUTHOR_NAME: 'Fixture',
    GIT_AUTHOR_EMAIL: 'fixture@example.org',
    GIT_COMMITTER_NAME: 'Fixture',
    GIT_COMMITTER_EMAIL: 'fixture@example.org',
  }
  const git = (...args: string[]) =>
    execFileSync('git', args, { cwd: root, env, encoding: 'utf8' }).trim()
  const files = [
    '.github/workflows/build.yml', '.github/workflows/actions.lock',
    '.github/dependabot.yml', 'tools/setup/action.yaml', 'src/app.mts',
  ]
  git('init', '-q')
  for (const file of files) {
    mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    if (file !== link) writeFileSync(path.join(root, file), 'before')
  }
  if (link) {
    symlinkSync(path.relative(path.dirname(link), changed), path.join(root, link))
  }
  git('add', '.')
  git('commit', '-qm', 'base')
  const base = git('rev-parse', 'HEAD')
  writeFileSync(path.join(root, changed), 'after')
  git('commit', '-qam', 'change')
  const output = path.join(root, 'outputs')
  const plan = (baseSha: string) => {
    writeFileSync(output, '')
    execFileSync('bash', ['-eo', 'pipefail', '-c', workflowStep('Select scanners').run], {
      cwd: root,
      env: { ...env, GITHUB_OUTPUT: output, RUNNER_TEMP: root, GITHUB_REPOSITORY: repo, BASE_SHA: baseSha },
    })
    const result = readFileSync(output, 'utf8')
    if ((link && link !== 'unrelated') || repo === 'SocketDev/workflows' || baseSha !== base) {
      expect(result).not.toContain('lookup_base=')
    }
    return result.match(/^online=(.*)$/m)?.[1]
  }
  expect(plan(base)).toBe(online)
  expect(plan('')).toBe('true')
  expect(plan('0'.repeat(40))).toBe('true')
  expect(plan('--output=/dev/null')).toBe('true')
})

test.each([
  ['plain', 'push', '[push, pull_request]', true],
  ['all files changed', 'push', '[push, pull_request]', false],
  ['mapping', 'push', '{push: {branches: [main]}}', true],
  ['was shared', 'workflow_call', 'push', false],
  ['now shared', 'push', '{workflow_call: {}}', false],
  ['shared list', 'push', '[push, workflow_call]', false],
  ['invalid', 'push', '[', false],
  ['duplicate event key', 'push', 'workflow_call\non: push', false],
  ['multiple documents', 'push', 'push\n---\nname: extra', false],
  ['nested event list', 'push', '[[pull_request]]', false],
  ['missing event', 'push', 'null', false],
  ['deleted', 'push', '', false],
  ['added', '', 'push', false],
  ['shared input', 'push', 'push', false],
  ['nested action', 'push', 'push', false],
] as const)('scopes online lookups for %s workflows', async (scenario, before, after, partial) => {
  const { root } = await temporaryRepo()
  const env = {
    PATH: root + path.delimiter + process.env.PATH,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_CONFIG_GLOBAL: '/dev/null',
    RUNNER_TEMP: root,
    WORKFLOW_TOOLS: repoRoot,
    GITHUB_REPOSITORY: 'SocketDev/consumer',
    GITHUB_OUTPUT: path.join(root, 'outputs'),
  }
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, env, encoding: 'utf8' }).trim()
  const changed = '.github/workflows/changed file.yml'
  const other = '.github/workflows/other.yml'
  const nested = '.github/actions/outer/action.yml'
  const leaf = '.github/actions/inner/action.yml'
  function commit(event: string) {
    if (event) writeFileSync(path.join(root, changed), `on: ${event}\n`)
    git('add', '.github')
    git('-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', 'fixture')
    return git('rev-parse', 'HEAD')
  }
  git('init', '-q')
  mkdirSync(path.join(root, '.github/workflows'), { recursive: true })
  writeFileSync(path.join(root, other), 'on: push\n')
  if (scenario === 'was shared' || scenario === 'now shared' || scenario === 'shared list') {
    writeFileSync(path.join(root, other), `on: push
jobs:
  call:
    uses: "./${changed}"
`)
  }
  if (scenario === 'nested action') {
    writeFileSync(path.join(root, other), `on: push
jobs:
  use-action:
    runs-on: ubuntu-latest
    steps:
      - uses: ./.github/actions/outer
`)
    for (const file of [nested, leaf]) {
      mkdirSync(path.dirname(path.join(root, file)), { recursive: true })
    }
    writeFileSync(path.join(root, nested), `name: Outer
runs:
  using: composite
  steps:
    - uses: ./.github/actions/inner
`)
    writeFileSync(path.join(root, leaf), `name: Inner
runs:
  using: composite
  steps:
    - shell: bash
      run: echo before
`)
  }
  const base = commit(before)
  if (scenario === 'nested action') {
    const file = path.join(root, leaf)
    writeFileSync(file, readFileSync(file, 'utf8').replace('echo before', 'echo after'))
  }
  if (scenario === 'all files changed') writeFileSync(path.join(root, other), 'on: pull_request\n')
  if (!after) git('rm', changed)
  if (scenario === 'shared input') writeFileSync(path.join(root, '.github/workflows/actions.lock'), '{}')
  commit(after)
  execFileSync('bash', ['-eo', 'pipefail', '-c', workflowStep('Select scanners').run], {
    cwd: root, env: { ...env, BASE_SHA: base },
  })
  const plan = readFileSync(env.GITHUB_OUTPUT, 'utf8')
  expect(plan).toContain('online=true')
  if (scenario === 'nested action') {
    expect(readFileSync(path.join(root, 'changed-lint-files'), 'utf8')).toBe(leaf + '\0')
  }
  writeFileSync(path.join(root, 'jactionlint'), `#!/bin/bash
echo "$*" >> "$RUNNER_TEMP/calls"
if [[ "$*" == *--online=strict* ]]; then exit 3; fi
`, { mode: 0o755 })
  const result = spawnSync('bash', ['-e', '-c', workflowStep('Check workflow policy and action references').run], {
    cwd: root,
    env: { ...env, ONLINE: 'true', LOOKUP_BASE: plan.match(/^lookup_base=(.*)$/m)?.[1] },
  })
  expect(result.status).toBeGreaterThan(0)
  const calls = readFileSync(path.join(root, 'calls'), 'utf8').trim().split('\n')
  expect(calls).toHaveLength(partial ? 2 : 1)
  expect(calls[0]).toContain(other)
  expect(calls.at(-1)).toContain('--online=strict')
  if (scenario === 'nested action') {
    for (const file of [nested, leaf]) {
      expect(calls[0]).toContain(file)
    }
  }
  if (partial) {
    expect(calls[0]).toContain('--no-online')
    expect(calls[0]).toContain(changed)
    expect(calls[1]).toContain(changed)
    expect(calls[1]).not.toContain(other)
  }
})

test('policy skips GitHub lookups unless the plan asks for them', async () => {
  const { root } = await temporaryRepo()
  const stub = '#!/bin/sh\nprintf "%s\\n" "$@" > "$RUNNER_TEMP/seen"\n'
  writeFileSync(path.join(root, 'jactionlint'), stub, { mode: 0o755 })
  writeFileSync(path.join(root, 'lint-files'), 'workflow.yml\0')
  const policy = (online: string) => {
    const result = spawnSync('bash', ['-e', '-c', workflowStep('Check workflow policy and action references').run], {
      cwd: root,
      env: {
        PATH: root + path.delimiter + process.env.PATH,
        RUNNER_TEMP: root,
        GITHUB_REPOSITORY: 'SocketDev/consumer',
        ONLINE: online,
        WORKFLOW_TOOLS: repoRoot,
      },
    })
    expect(result.status).toBe(0)
    return readFileSync(path.join(root, 'seen'), 'utf8').split('\n')
  }
  const offline = policy('')
  expect(offline).toContain('--no-online')
  expect(offline.some(arg => arg.startsWith('--online'))).toBe(false)
  const online = policy('true')
  expect(online).toEqual(expect.arrayContaining(['--online=strict', '--online-token-env=GH_TOKEN']))
  expect(online).not.toContain('--no-online')
})

test.each([
  ['jactionlint', 'Check workflow syntax', 'lint-files'],
  ['jactionlint', 'Check workflow policy and action references', 'lint-files'],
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
      WORKFLOW_TOOLS: repoRoot,
      GH_TOKEN: 'fixture',
      GITHUB_REPOSITORY: 'SocketDev/workflows',
      ONLINE: 'true',
    },
  })
  expect(result.status).toBe(1)
  const seen = readFileSync(path.join(root, 'seen'), 'utf8').split('\n')
  if (tool === 'jactionlint') expect(seen).toContain('--show-doc-urls')
  if (step === 'Check workflow policy and action references') {
    expect(seen).toEqual(expect.arrayContaining([
      '--profile=default', '--online=strict', '--online-token-env=GH_TOKEN',
      '--no-ignores', '--config-file', path.join(root, 'jactionlint.yaml'),
    ]))
  }
  expect(seen).toContain('first action.yml')
  expect(seen).not.toContain('second action.yml')
})

const releaseImage = 'ghcr.io/owner/sample.action:1.2.3'
const dockerAction = (image: string) =>
  `runs:\n  using: docker\n  image: "docker://${image}" # release\n`

test.each([
  ['root action', 'action.yml', dockerAction(releaseImage), true],
  ['inline YAML', 'action.yaml', `runs: {using: docker, image: 'docker://${releaseImage}'}`, true],
  ['other repo', 'action.yml', dockerAction('ghcr.io/owner/sample-action:1.2.3'), false],
  ['other owner', 'action.yml', dockerAction('ghcr.io/other/sample.action:1.2.3'), false],
  ['other registry', 'action.yml', dockerAction('docker.io/owner/sample.action:1.2.3'), false],
  ['latest tag', 'action.yml', dockerAction('ghcr.io/owner/sample.action:latest'), false],
  ['digest', 'action.yml', dockerAction(`${releaseImage}@sha256:${'a'.repeat(64)}`), false],
  ['example in a description', 'action.yml',
    `description: |\n  image: docker://${releaseImage}\nruns: {using: composite, steps: []}`, false],
] as const)('limits the release-image policy for %s', async (_, file, action, allowed) => {
  const { root } = await temporaryRepo()
  mkdirSync(path.join(root, 'nested'))
  writeFileSync(path.join(root, file), action)
  writeFileSync(path.join(root, 'nested/action.yml'), dockerAction(releaseImage))
  writeFileSync(path.join(root, 'lint-files'), `${file}\0nested/action.yml\0`)
  writeFileSync(path.join(root, 'jactionlint'), `#!/bin/bash
set -eu
[[ "$1" == --config-file && " $* " == *" --online=strict "* ]]
config=$2
until [[ "$1" == -- ]]; do shift; done
shift
for file; do cp "$config" "$file.config"; done
`, { mode: 0o755 })
  execFileSync('bash', ['-c', workflowStep('Check workflow policy and action references').run], {
    cwd: root,
    env: {
      PATH: root + path.delimiter + process.env.PATH,
      RUNNER_TEMP: root,
      GITHUB_REPOSITORY: 'Owner/Sample.Action',
      ONLINE: 'true',
      WORKFLOW_TOOLS: repoRoot,
    },
  })
  const policy = { rules: { 'unpinned-images': { policies: { [releaseImage]: 'tag-pin' } } } }
  expect(parse(readFileSync(path.join(root, file + '.config'), 'utf8'))).toEqual(allowed ? policy : {})
  expect(parse(readFileSync(path.join(root, 'nested/action.yml.config'), 'utf8'))).toEqual({})
})

const approved = 'claude-comment.yml'
const ordinary = 'ordinary.yml'

test.each([
  { files: [ordinary], fail: '', file: '' },
  { files: [approved], fail: '', file: '' },
  { files: [ordinary, approved], fail: '', file: '' },
  { files: [ordinary, approved], fail: '--offline', file: ordinary },
  { files: [ordinary, approved], fail: '--gh-token', file: ordinary },
  { files: [ordinary, approved], fail: '--gh-token', file: approved },
])('runs zizmor on $files with $fail failing for $file', async ({ files, fail, file }) => {
  const { root } = await temporaryRepo()
  const read = (name: string) => readFileSync(path.join(root, name), 'utf8')
  writeFileSync(path.join(root, approved), readFileSync(path.join(repoRoot, 'approved-workflows', approved)))
  writeFileSync(path.join(root, ordinary), 'name: Build\n')
  writeFileSync(path.join(root, 'audit-files'), files.join('\0') + '\0')
  writeFileSync(path.join(root, 'zizmor'), `#!/bin/sh
echo "$*" >> "$RUNNER_TEMP/seen"
if [ "$1" = "$FAIL_PASS" ]; then
  for arg do
    if [ "$arg" = "$FAIL_FILE" ]; then exit 1; fi
  done
fi
`, { mode: 0o755 })
  const result = spawnSync('bash', ['-eo', 'pipefail', '-c', workflowStep('Audit workflow security').run], {
    cwd: root,
    env: {
      PATH: root + path.delimiter + process.env.PATH,
      RUNNER_TEMP: root,
      WORKFLOW_TOOLS: repoRoot,
      GITHUB_REPOSITORY: 'SocketDev/example',
      FAIL_PASS: fail,
      FAIL_FILE: file,
      GH_TOKEN: 'fixture',
    },
  })
  expect(result.status, result.stderr.toString()).toBe(fail ? 1 : 0)
  if (fail) {
    const phase = fail === '--offline' ? 'offline' : 'online'
    expect(result.stdout.toString()).toContain(`The ${phase} zizmor scan failed`)
  }
  const calls = read('seen').trim().split('\n')
  const flags = '--no-ignores --min-severity medium --format json-v1 --'
  if (!files.includes(approved)) {
    expect(calls).toEqual([`--gh-token fixture --no-config ${flags} ${ordinary}`])
    return
  }
  expect(parse(read('reviewed.yml')).rules).toEqual({ 'dangerous-triggers': { disable: true } })
  const online = `--gh-token fixture --config ${root}/reviewed.yml ${flags} ${files.join(' ')}`
  if (!files.includes(ordinary)) {
    expect(calls).toEqual([online])
    return
  }
  expect(parse(read('offline.yml')).rules).toEqual({ artipacked: { disable: true } })
  expect(calls).toEqual([`--offline --config ${root}/offline.yml ${flags} ${ordinary}`, online])
})

const oddFile = 'a,b:%0A\nnext.yml'
const finding = {
  ident: 'artipacked',
  fixes: [{ title: 'disable Git login', disposition: 'unsafe' }],
  desc: 'Check the token',
  url: 'https://docs.zizmor.sh/audits/#artipacked',
  locations: [{
    symbolic: {
      kind: 'Primary',
      key: { Local: { verbatim_path: oddFile } },
      annotation: 'does not set persist-credentials: false',
    },
    concrete: { location: { start_point: { row: 3 } } },
  }],
}

const suggested = {
  ...finding, ident: 'template-injection',
  fixes: [...finding.fixes, { title: 'use an environment variable', disposition: 'safe' }],
}

const auditReview = 'Request a review in SocketDev/workflows'

async function runZizmorReport(phase: 'offline' | 'online', code: number, report: string) {
  const { root } = await temporaryRepo()
  const output = path.join(root, 'output')
  const files = [oddFile]
  if (phase === 'offline') {
    writeFileSync(path.join(root, approved), readFileSync(path.join(repoRoot, 'approved-workflows', approved)))
    files.push(approved)
  }
  writeFileSync(path.join(root, 'audit-files'), files.join('\0') + '\0')
  writeFileSync(path.join(root, 'zizmor'), `#!/bin/sh
if [ "$1" = "$FAIL_PASS" ]; then
  printf "%s" "$REPORT"
  exit "$CODE"
fi
echo '[]'
`, { mode: 0o755 })
  const result = spawnSync('bash', ['-ec', workflowStep('Audit workflow security').run], {
    cwd: root, encoding: 'utf8',
    env: {
      PATH: root + path.delimiter + process.env.PATH,
      RUNNER_TEMP: root, WORKFLOW_TOOLS: repoRoot, GITHUB_OUTPUT: output,
      GITHUB_REPOSITORY: 'SocketDev/example', GH_TOKEN: 'fixture',
      FAIL_PASS: phase === 'offline' ? '--offline' : '--gh-token',
      CODE: String(code), REPORT: report, AUDIT_REVIEW: auditReview,
    },
  })
  expect(result.status, result.stderr).toBe(1)
  const summary = readFileSync(output, 'utf8').trim()
  expect(summary).not.toContain('\n')
  expect(summary.startsWith(phase + '_reason=')).toBe(true)
  return { stdout: result.stdout, reason: summary.slice(summary.indexOf('=') + 1) }
}

test.each([
  { code: 14, report: JSON.stringify([suggested]), reason: 'a,b:%250A%0Anext.yml:4 [template-injection]' },
  { code: 14, report: JSON.stringify([{ ...finding, ident: 'dangerous-triggers' }]), reason: 'a,b:%250A%0Anext.yml:4 [dangerous-triggers]' },
  { code: 13, report: JSON.stringify([finding]), reason: 'a,b:%250A%0Anext.yml:4 [artipacked]' },
  { code: 14, report: '[{', reason: 'Could not read the zizmor findings' },
  { code: 14, report: '[]', reason: 'Could not read the zizmor findings' },
  { code: 1, report: '', reason: 'Scanner stopped with exit code 1' },
])('reports zizmor exit $code without losing the failure', async ({ code, report, reason }) => {
  const { stdout, reason: summary } = await runZizmorReport('online', code, report)
  expect(summary).toContain(reason)
  expect(summary).not.toContain('disable Git login')
  if (reason.includes('template-injection')) expect(summary).toContain('use an environment variable')
  if (reason.includes('dangerous-triggers')) {
    expect(summary).toContain(auditReview)
    expect(summary).toContain('Keep PR code out')
  } else {
    expect(summary).not.toContain(auditReview)
  }
  if (code === 13) {
    expect(summary).toContain('If later Git steps do not need the token')
    expect(summary).toContain('check the pinned version')
    expect(stdout).toContain('::error file=a%2Cb%3A%250A%0Anext.yml,line=4::')
    expect(summary).toContain('persist-credentials: false')
    expect(summary).toContain(finding.url)
  }
})

const auditGuide = 'https://github.com/SocketDev/workflows/blob/test/README.md#fix-a-failed-check'

test('a clean online scan keeps the first readable offline alert in the failed step', async () => {
  const trigger = { ...finding, ident: 'dangerous-triggers' }
  const unreadable = { locations: [], desc: 'private source' }
  const report = JSON.stringify([unreadable, trigger, unreadable, suggested])
  const { stdout, reason } = await runZizmorReport('offline', 14, report)
  expect(stdout).toContain('Running the online zizmor scan.')
  expect(stdout).toContain('Unreadable zizmor alerts: 2')
  expect(stdout).not.toContain('private source')
  expect(stdout.match(/::error file=/g)).toHaveLength(2)
  expect(stdout).toContain('[template-injection]')
  const gate = workflowStep('Require successful scans')
  expect(gate.env?.OFFLINE_REASON).toBe('${{ steps.security.outputs.offline_reason }}')
  expect(gate.env?.ONLINE_REASON).toBe('${{ steps.security.outputs.online_reason }}')
  const result = spawnSync('bash', ['-ec', gate.run], {
    encoding: 'utf8',
    env: { SECURITY: 'failure', OFFLINE_REASON: reason, AUDIT_GUIDE: auditGuide },
  })
  expect(result.status).toBe(1)
  expect(result.stdout).toContain('zizmor offline scan: a,b:%250A%0Anext.yml:4 [dangerous-triggers]')
  expect(result.stdout).not.toContain('zizmor online scan:')
})

test('names failed scans and keeps both zizmor results in the last step', () => {
  const step = workflowStep('Require successful scans')
  const result = spawnSync('bash', ['-ec', step.run], {
    encoding: 'utf8',
    env: {
      AUDIT_GUIDE: auditGuide, AUDIT_REVIEW: auditReview,
      SYNTAX: 'failure', POLICY: 'success', SECURITY: 'failure', CLAUDE: 'failure',
      OFFLINE_REASON: 'build.yml:4 [dangerous-triggers]', ONLINE_REASON: 'Scanner stopped with exit code 1',
    },
  })
  expect(result.status).toBe(1)
  expect(result.stdout).toContain(auditGuide)
  expect(result.stdout).toContain('Check workflow syntax')
  expect(result.stdout).not.toContain('Check workflow policy')
  expect(result.stdout).toContain(
    "Open 'Scan Claude configuration' for the reason, scanned commit, and private scan steps.",
  )
  expect(result.stdout).toContain('Audit workflow security')
  expect(result.stdout).toContain('zizmor offline scan: build.yml:4 [dangerous-triggers]')
  expect(result.stdout).toContain('zizmor online scan: Scanner stopped with exit code 1')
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
  writeFileSync(path.join(root, 'lint-files'), 'missing/action.yml\0')
  expect(check().stderr.toString()).toContain('Expected a tracked workflow input')
  writeFileSync(path.join(root, 'lint-files'), 'actions/action.yml\0')
  symlinkSync('../outside', path.join(repo, 'zizmor.yml'))
  expect(check().status).toBe(0)
  symlinkSync('../../outside', path.join(repo, 'actions/other.yml'))
  writeFileSync(path.join(root, 'lint-files'), 'actions/other.yml\0')
  const external = check()
  expect(external.status).toBeGreaterThan(0)
  expect(external.stderr.toString()).toContain('Expected a tracked')
})

test('reads the Node archive and checksum from the trusted checkout', async () => {
  const { root } = await temporaryRepo()
  mkdirSync(path.join(root, '.config'))
  const pin = path.join(root, '.config/runtimes.json')
  const output = path.join(root, 'env')
  const run = () =>
    spawnSync(
      '/bin/bash',
      ['-e', '-c', workflowStep('Read the pinned Node.js release').run],
      {
        cwd: root,
        env: { GITHUB_ENV: output, PATH: process.env.PATH },
      },
    )
  const archive = 'node-v26.1.2-linux-x64.tar.xz'
  const hash = 'b'.repeat(64)
  const setPin = (version: string, sha256: string) =>
    writeFileSync(pin, JSON.stringify({ node: { version, 'linux-x64': { sha256 } } }))
  setPin('26.1.2', 'bad')
  expect(run().status).not.toBe(0)
  setPin('26.1.2\nUNEXPECTED=value', hash)
  expect(run().status).not.toBe(0)
  setPin('26.1.2', hash)
  expect(run().status).toBe(0)
  expect(readFileSync(output, 'utf8')).toBe(
    `NODE_ARCHIVE=${archive}\nNODE_SHA256=${hash}\n`,
  )
})

test('the final gate reports failed scans even if a later step fails', () => {
  const gate = workflowStep('Require successful scans')
  const checks = [
    'Check workflow syntax', 'Check workflow policy and action references',
    'Audit workflow security', 'Scan Claude configuration',
  ].map(name => {
    const step = workflowStep(name)
    expect(step['continue-on-error']).toBe(true)
    expect(step.id).toBeTruthy()
    return `steps.${step.id}.outcome == 'failure'`
  })
  expect(gate.if).toBe('${{ !cancelled() && (' + checks.join(' || ') + ') }}')
  expect(gate['continue-on-error']).toBeFalsy()
  expect(spawnSync('bash', ['-c', gate.run]).status).toBe(1)
})

test.each([
  ['SocketDev/workflows', 1, false],
  ['SocketDev/consumer', 1, true],
  ['SocketDev/consumer', 2, false],
  ['SocketDev/consumer', 3, false],
] as const)('policy in %s handles scanner status %i', async (repo, status, pass) => {
  const { root } = await temporaryRepo()
  writeFileSync(path.join(root, 'jactionlint'), `#!/bin/sh\nexit ${status}\n`, { mode: 0o755 })
  writeFileSync(path.join(root, 'lint-files'), 'workflow.yml\0')
  const result = spawnSync('bash', ['-e', '-c', workflowStep('Check workflow policy and action references').run], {
    cwd: root,
    env: { PATH: root + path.delimiter + process.env.PATH, RUNNER_TEMP: root, GITHUB_REPOSITORY: repo, WORKFLOW_TOOLS: repoRoot },
  })
  expect(result.status === 0).toBe(pass)
  if (pass) expect(result.stdout.toString()).toContain('::warning::')
})

test('a deadline on the whole online lint batch fails the scan', async () => {
  const { root } = await temporaryRepo()
  writeFileSync(path.join(root, 'timeout'), '#!/bin/sh\nprintf "%s\\n" "$@"\nexit 124\n', { mode: 0o755 })
  writeFileSync(path.join(root, 'lint-files'), 'workflow.yml\0')
  const output = path.join(root, 'output')
  const result = spawnSync('bash', ['-e', '-c', workflowStep('Check workflow policy and action references').run], {
    cwd: root,
    env: { PATH: root + path.delimiter + process.env.PATH, RUNNER_TEMP: root, GITHUB_REPOSITORY: 'SocketDev/consumer', ONLINE: 'true', WORKFLOW_TOOLS: repoRoot, GITHUB_OUTPUT: output },
    encoding: 'utf8',
  })
  expect(result.status).toBe(124)
  expect(readFileSync(output, 'utf8')).toBe('timed_out=true\n')
  expect(result.stdout.trimEnd().split('\n')).toEqual([
    '--kill-after=5s', '2m', 'bash',
    path.join(repoRoot, 'scripts/workflows/audit/jactionlint/check-policy.sh'),
  ])
})

test.each([
  ['SocketDev/workflows', 'true', 'two-minute limit'],
  ['SocketDev/consumer', 'true', 'two-minute limit'],
  ['SocketDev/workflows', '', 'All jactionlint findings block this repo'],
  ['SocketDev/consumer', '', 'Policy findings only warn here'],
])('explains policy failures in %s (timeout %j)', (repo, timedOut, hint) => {
  const result = spawnSync('bash', ['-ec', workflowStep('Require successful scans').run], {
    env: { GITHUB_REPOSITORY: repo, POLICY: 'failure', TIMED_OUT: timedOut }, encoding: 'utf8',
  })
  expect(result.status).toBe(1)
  expect(result.stdout).toContain('Check workflow policy and action references')
  expect(result.stdout).toContain(hint)
})

const skillGuidePath = '.claude/skills/reviewing-audits/references/skill.md'

test('links to the skill guide at the workflow commit', async () => {
  const { root } = await temporaryRepo()
  const git = (...args: string[]) => execFileSync('git', args, { cwd: root, encoding: 'utf8' }).trim()
  git('init', '-q')
  mkdirSync(path.dirname(path.join(root, skillGuidePath)), { recursive: true })
  writeFileSync(path.join(root, skillGuidePath), 'Guide')
  git('add', '--', skillGuidePath)
  git('-c', 'user.name=Fixture', '-c', 'user.email=fixture@example.org',
    'commit', '-q', '--no-gpg-sign', '-m', 'Add guide')
  const sha = git('rev-parse', 'HEAD')
  const output = path.join(root, 'env')
  const step = workflowStep('Locate skill tools')
  expect(step.env?.WORKFLOW_SHA).toBe('${{ job.workflow_sha }}')
  execFileSync('bash', ['-ec', step.run], {
    cwd: root,
    env: {
      PATH: process.env.PATH, GITHUB_WORKSPACE: root, GITHUB_ENV: output,
      GITHUB_REPOSITORY: 'SocketDev/workflows', GITHUB_SHA: sha, WORKFLOW_SHA: sha,
    },
    stdio: 'pipe',
  })
  expect(readFileSync(output, 'utf8').split('\n')).toContain(
    `AUDIT_SKILL_GUIDE=https://github.com/SocketDev/workflows/blob/${sha}/${skillGuidePath}`,
  )
})

test.each([
  [124, 'SkillSpector exceeded the 15-minute scan limit.'],
  [137, 'Check the job time and runner logs'],
  [2, 'Fix the first scan error'],
  [1, 'Check the messages above for scan gaps or new findings'],
  [0, ''],
] as const)('shows the guide only for a failed skill scan (exit %i)', async (code, hint) => {
  const { root } = await temporaryRepo()
  const step = workflowStep('Scan tracked skills')
  const skillGuide = `https://github.com/example/workflows/blob/${'a'.repeat(40)}/${skillGuidePath}`
  writeFileSync(path.join(root, 'timeout'), `#!/bin/sh\nprintf "%s\\n" "$@"\nexit ${code}\n`, { mode: 0o755 })
  const result = spawnSync('bash', ['-e', '-c', step.run], {
    cwd: root, encoding: 'utf8',
    env: {
      PATH: root + path.delimiter + process.env.PATH, RUNNER_TEMP: root,
      WORKFLOW_TOOLS: repoRoot, AUDIT_GUIDE: auditGuide, AUDIT_SKILL_GUIDE: skillGuide, AUDIT_REVIEW: auditReview,
      GITHUB_SHA: 'b'.repeat(40), GITHUB_RUN_ID: '24', GITHUB_RUN_ATTEMPT: '2',
      SOCKET_LIVE_OSV: code === 2 ? 'true' : 'false',
    },
  })
  expect(result.status).toBe(code)
  expect(result.stdout.split('\n').slice(0, 2)).toEqual(['--kill-after=5s', '15m'])
  expect(result.stdout.includes(skillGuide)).toBe(code !== 0)
  expect(result.stdout).not.toContain(auditGuide)
  if (code) {
    expect(result.stdout).toMatch(/Scanner: skillspector \(\d+\.\d+\.\d+, static scan, /)
    expect(result.stdout).toContain(code === 2 ? 'live OSV' : 'bundled advisories')
    expect(result.stdout).toContain(`Scanned commit: ${'b'.repeat(40)}`)
    expect(result.stdout).toMatch(/Workflow commit: [0-9a-f]{40}/)
    expect(result.stdout).toContain('GitHub run: 24, attempt 2')
    expect(result.stdout).toMatch(/Failure time \(UTC\): \d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}/)
  } else {
    expect(result.stdout).not.toContain('Scanner:')
  }
  const error = result.stdout.split('\n').find(line => line.startsWith('::error::')) ?? ''
  expect(error).not.toContain(auditReview)
  if (code) expect(error).toContain(hint)
  else expect(result.stdout).not.toContain('::error')
})

test('Audit Repo runs the same checks under separate job names', () => {
  const read = (file: string) =>
    parse(readFileSync(path.join(repoRoot, '.github/workflows', file), 'utf8'))
  const current = read('audit-gha-workflows.yml')
  const next = read('audit-repo.yml')
  expect(next.concurrency.group).not.toBe(current.concurrency.group)
  expect(Object.keys(next.jobs).sort()).toEqual(Object.keys(current.jobs).sort())
  for (const id of Object.keys(current.jobs)) {
    const { name, ...job } = current.jobs[id]
    const { name: nextName, ...nextJob } = next.jobs[id]
    expect(nextName).not.toBe(name)
    expect(nextJob).toEqual(job)
  }
})

test('only the independent skills job can read audit history', () => {
  const workflow = parse(readFileSync(path.join(repoRoot, '.github/workflows/audit-gha-workflows.yml'), 'utf8'))
  const { zizmor, skills } = workflow.jobs
  expect(workflow.permissions).toEqual({})
  expect(zizmor.permissions).toEqual({ contents: 'read' })
  expect(skills.permissions).toEqual({ contents: 'read', actions: 'read', 'pull-requests': 'read' })
  expect(skills.needs).toBeUndefined()
  expect(zizmor.needs).toBeUndefined()
  expect(workflowStep('Scan tracked skills')['continue-on-error']).toBeFalsy()
  expect(workflowStep('Fetch missing security tools').run).not.toContain('skillspector')
  const ids = skills.steps.map((step: { id?: string }) => step.id)
  expect(ids.indexOf('skills_plan')).toBeGreaterThanOrEqual(0)
  expect(ids.indexOf('archives')).toBeGreaterThan(ids.indexOf('skills_plan'))
  for (const name of ['Install SkillSpector', 'Apply the SkillSpector text cache backport', 'Restore skill wheels']) {
    expect(workflowStep(name).if).toBe("${{ steps.skills_plan.outputs.scan == 'true' && steps.skill_archive.outputs.ready != 'true' }}")
  }
  for (const name of ['Restore the pinned SkillSpector archive', 'Scan tracked skills', 'Check out skill inputs']) {
    expect(workflowStep(name).if).toBe("${{ steps.skills_plan.outputs.scan == 'true' }}")
  }
})

test.each(['', 'false', 'true'])('only fetches SkillSpector for an explicit scan (%s)', async scan => {
  const { root } = await temporaryRepo()
  mkdirSync(path.join(root, 'scripts'))
  writeFileSync(path.join(root, 'scripts/restore-archive.sh'), 'echo "$@"')
  const workflow = parse(readFileSync(path.join(repoRoot, '.github/workflows/audit-gha-workflows.yml'), 'utf8'))
  const step = workflow.jobs.skills.steps.find((s: { id?: string }) => s.id === 'archives')
  expect(step.env.SKILLSPECTOR_SCAN).toBe('${{ steps.skills_plan.outputs.scan }}')
  const args = execFileSync('bash', ['-ec', step.run], {
    cwd: root, encoding: 'utf8', env: { PATH: process.env.PATH, SKILLSPECTOR_SCAN: scan },
  })
  expect(args.trim()).toBe(scan === 'true' ? 'skillspector' : '')
})

test('the workflow job alone shares online action lookups', () => {
  for (const name of ['Restore linter wheels', 'Save verified downloads']) {
    expect(workflowStep(name).env).toMatchObject({
      DEFAULT_BRANCH: '${{ github.event.repository.default_branch }}',
      ONLINE: '${{ steps.plan.outputs.online }}',
    })
  }
  expect(workflowStep('Save verified skill wheels').env).toEqual({ SKILLSPECTOR: 'true' })
})
