import { execFileSync, spawnSync } from 'node:child_process'
import {
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
  symlinkSync,
  writeFileSync,
} from 'node:fs'
import path from 'node:path'
import { pathToFileURL } from 'node:url'
import { expect, test } from 'vitest'

import { repoRoot } from '../../../../scripts/paths/repo.mts'
import { workflowStep } from '../../../helpers/workflow.mts'
import { temporaryRepo } from '../../../helpers/repo.mts'

function file(dir: string, name: string, contents: string, mode = 0o644) {
  const dest = path.join(dir, name)
  mkdirSync(path.dirname(dest), { recursive: true })
  writeFileSync(dest, contents, { mode })
}

async function runner(
  targetFiles: Record<string, string>,
  link?: { name: string; target: string },
  base?: 'parent' | 'later',
) {
  const root = realpathSync((await temporaryRepo()).root)
  const workspace = path.join(root, 'workspace')
  const bin = path.join(root, 'bin')
  const remotes = path.join(root, 'remotes')
  const env: Record<string, string> = {
    PATH: bin + path.delimiter + process.env.PATH,
    HOME: root,
    GIT_CONFIG_NOSYSTEM: '1',
    GIT_ALLOW_PROTOCOL: 'file',
    GITHUB_REPOSITORY: 'SocketDev/consumer',
    GITHUB_WORKSPACE: workspace,
    GITHUB_ENV: path.join(root, 'env'),
    GITHUB_OUTPUT: path.join(root, 'output'),
    GITHUB_PATH: path.join(root, 'path'),
    RUNNER_TEMP: root,
  }
  mkdirSync(workspace)
  function git(cwd: string, ...args: string[]) {
    return execFileSync('git', args, { cwd, env, encoding: 'utf8' }).trim()
  }
  file(
    root,
    '.gitconfig',
    `[url "${pathToFileURL(remotes).href}/"]
  insteadOf = https://github.com/
[user]
  name = Fixture
  email = fixture@example.org
`,
  )
  function remote(name: string, files: Record<string, string>) {
    const dir = path.join(remotes, 'SocketDev', name + '.git')
    mkdirSync(dir, { recursive: true })
    git(dir, 'init', '-q')
    git(dir, 'config', 'uploadpack.allowFilter', 'true')
    git(dir, 'commit', '--allow-empty', '-qm', 'parent')
    for (const [name, contents] of Object.entries(files))
      file(dir, name, contents)
    if (name === 'consumer' && link) {
      symlinkSync(link.target, path.join(dir, link.name))
    }
    git(dir, 'add', '.')
    git(dir, 'commit', '-qm', 'fixture')
    const pinned = git(dir, 'rev-parse', 'HEAD')
    git(dir, 'commit', '--allow-empty', '-qm', 'later commit')
    return pinned
  }
  env.GITHUB_SHA = remote('consumer', targetFiles)
  const consumer = path.join(remotes, 'SocketDev/consumer.git')
  const baseSha = base && git(consumer, 'rev-parse', base === 'parent' ? 'HEAD~2' : 'HEAD')
  const pin = 'tool==1 --hash=x # https://example.org/wheel.whl\n'
  const toolFiles = [
    'approved-workflows/claude-comment.yml',
    'scripts/workflows/audit/zizmor/scan.sh',
    'scripts/workflows/audit/zizmor/report.mts',
    'scripts/paths/repo.mts',
    'scripts/project-claude-files.mts',
    'scripts/reviewed-triggers.mts',
    'scripts/check-npm-lock.mts',
    'scripts/install-scanners.sh',
    'scripts/scan-skills.py',
    'scripts/workflows/audit/agentshield/scan.sh',
    'scripts/workflows/audit/jactionlint/check-policy.sh',
    'scripts/workflows/audit/skillspector/scan.sh',
    'scripts/workflows/audit/failure-context.sh',
    '.config/security-tools/agentshield/package.json',
    '.config/security-tools/agentshield/package-lock.json',
  ]
  const workflowSha = remote('workflows', {
    ...Object.fromEntries(
      toolFiles.map(name => [
        name,
        readFileSync(path.join(repoRoot, name), 'utf8'),
      ]),
    ),
    'docs/unused.md': 'tool documentation',
    'skills/sample/SKILL.md': 'Sample workflow skill',
    '.config/security-tools/jactionlint.txt': pin,
    '.config/security-tools/zizmor.txt': pin,
    '.config/security-tools/skillspector.txt': pin,
  })
  const calls = path.join(root, 'calls')
  mkdirSync(calls)
  const recorder = [
    '#!/bin/sh',
    'printf "%s\\0" "$PWD" "$@" >> "$RUNNER_TEMP/calls/${0##*/}"',
  ].join('\n')
  // Record scanner inputs without installing packages or calling a service.
  for (const name of [
    'curl',
    'npm',
    'python3.12',
    'agentshield',
    'jactionlint',
    'zizmor',
  ]) {
    file(bin, name, recorder, 0o755)
  }
  const outputs: Record<string, string> = {}
  function run(name: string) {
    const step = workflowStep(name)
    const context: Record<string, string> = {
      "${{ steps.archives.outputs.zizmor && 'jactionlint' || steps.plan.outputs.linters }}": outputs.linters,
      '${{ steps.plan.outputs.online }}': outputs.online ?? '',
      '${{ github.event.pull_request.base.sha || github.event.merge_group.base_sha || github.event.before }}':
        baseSha ?? '',
      '${{ steps.plan.outputs.lookup_base }}': outputs.lookup_base ?? '',
      '${{ github.token }}': 'fixture',
      '${{ job.workflow_sha }}': workflowSha,
      '${{ env.WORKFLOW_TOOLS }}': env.WORKFLOW_TOOLS,
    }
    const stepEnv = Object.fromEntries(
      Object.entries(step.env ?? {}).map(([k, v]) => [k, context[v] ?? v]),
    )
    execFileSync('bash', ['--noprofile', '--norc', '-eo', 'pipefail', '-c', step.run], {
      cwd:
        step['working-directory'] === '.'
          ? workspace
          : (context[step['working-directory'] ?? ''] ??
            path.join(workspace, 'target')),
      env: { ...env, ...stepEnv },
    })
  }
  run('Fetch the event commit')
  run('Select scanners')
  const skillWorkspace = path.join(workspace, 'skill-job')
  mkdirSync(skillWorkspace)
  execFileSync('bash', ['-eo', 'pipefail', '-c', workflowStep('Find tracked skills').run], {
    cwd: skillWorkspace, env: { ...env, GH_TOKEN: 'fixture' },
  })
  function readAssignments(filename: string) {
    return Object.fromEntries(readFileSync(filename, 'utf8').trim().split('\n').map(line => {
      const split = line.indexOf('=')
      return [line.slice(0, split), line.slice(split + 1)]
    }))
  }
  Object.assign(outputs, readAssignments(env.GITHUB_OUTPUT))
  if (outputs.linters || outputs.agentshield)
    run('Check out scanner inputs')
  run('Locate the scanner tools')
  Object.assign(env, readAssignments(env.GITHUB_ENV))
  file(
    env.WORKFLOW_TOOLS,
    '.config/security-tools/agentshield/node_modules/.bin/agentshield',
    recorder + `\necho '{"summary":{"filesScanned":1,"totalFindings":0,"critical":0,"high":0,"medium":0,"low":0,"info":0}}'`,
    0o755,
  )
  function scan() {
    for (const name of [
      'Install workflow scanners',
      'Check workflow syntax',
      'Check workflow policy and action references',
      'Audit workflow security',
      'Scan Claude configuration',
      'Install SkillSpector',
    ])
      run(name)
    file(root, 'security-tools/bin/python', recorder, 0o755)
    run('Scan tracked skills')
    function args(name: string) {
      return readFileSync(path.join(calls, name), 'utf8')
        .split('\0')
        .slice(0, -1)
    }
    return args
  }
  return { env, git, scan, outputs, baseSha, workflowSha, target: path.join(workspace, 'target') }
}

test.each([
  ['blobless checkout at the workflow revision', true, true],
  ['complete checkout at the workflow revision', false, true],
  ['complete checkout at a different revision', false, false],
] as const)('fetches pinned tools with a %s', async (_name, blobless, sameRevision) => {
  const { env, git, workflowSha } = await runner({ 'README.md': 'Consumer fixture' })
  const workspace = path.join(env.GITHUB_WORKSPACE, 'self-audit')
  const target = path.join(workspace, 'target')
  const tools = path.join(workspace, 'tools')
  const upstream = 'https://github.com/SocketDev/workflows.git'
  const repos = path.join(env.RUNNER_TEMP, 'remotes')
  const eventSha = sameRevision
    ? workflowSha
    : git(path.join(repos, 'SocketDev/workflows.git'), 'rev-parse', 'HEAD')
  mkdirSync(workspace)
  const stepEnv = {
    ...env,
    GITHUB_REPOSITORY: 'SocketDev/workflows',
    GITHUB_WORKSPACE: workspace,
    GITHUB_SHA: eventSha,
    GITHUB_OUTPUT: path.join(workspace, 'output'),
    WORKFLOW_SHA: workflowSha,
    GH_TOKEN: 'fixture',
    BASE_SHA: '',
  }
  const fetchStep = blobless ? 'Find tracked skills' : 'Fetch the event commit'
  execFileSync('bash', ['-eo', 'pipefail', '-c', workflowStep(fetchStep).run], {
    cwd: workspace, env: stepEnv,
  })
  if (blobless) {
    expect(readFileSync(stepEnv.GITHUB_OUTPUT, 'utf8')).toContain('skillspector=true')
    expect(git(target, 'rev-list', '--objects', '--missing=print', 'HEAD')).toMatch(/^\?/m)
  }
  const locateStep = blobless ? 'Locate skill tools' : 'Locate the scanner tools'
  execFileSync('bash', ['-eo', 'pipefail', '-c', workflowStep(locateStep).run], {
    cwd: target, env: stepEnv,
  })
  const source = sameRevision && !blobless ? target : upstream
  expect(git(tools, 'config', '--get', 'remote.origin.url')).toBe(source)
  expect(git(tools, 'rev-parse', 'HEAD')).toBe(workflowSha)
  expect(readFileSync(path.join(tools, '.config/security-tools/skillspector.txt'), 'utf8')).toContain('tool==1')
  if (blobless) {
    expect(existsSync(path.join(target, 'skills/sample/SKILL.md'))).toBe(false)
    expect(git(target, 'rev-list', '--objects', '--missing=print', 'HEAD')).toMatch(/^\?/m)
  }
})

test('scans the consumer commit with the pinned workflow tools', { timeout: 15_000 }, async () => {
  const approved = '.github/workflows/claude-comment.yml'
  const { env, git, scan, workflowSha } = await runner({
    '.github/workflows/build.yml': 'name: Build',
    [approved]: readFileSync(
      path.join(repoRoot, 'approved-workflows/claude-comment.yml'),
      'utf8',
    ),
    'CLAUDE.md': 'Repository instructions',
    'skills/sample skill/SKILL.md': 'Sample skill',
    '.config/security-tools/skillspector.txt': 'consumer file',
  })
  const workspace = path.join(env.GITHUB_WORKSPACE, 'target')
  const skillRoot = path.join(env.GITHUB_WORKSPACE, 'skill-job/target')
  const skill = path.join(skillRoot, 'skills/sample skill/SKILL.md')
  expect(existsSync(skill)).toBe(false)
  execFileSync('bash', ['-eo', 'pipefail', '-c', workflowStep('Check out skill inputs').run], {
    cwd: skillRoot, env: { ...env, GH_TOKEN: 'fixture' },
  })
  expect(readFileSync(skill, 'utf8')).toBe('Sample skill')
  expect(git(skillRoot, 'config', '--local', '--list')).not.toMatch(/extraheader|fixture:/i)
  const tools = env.WORKFLOW_TOOLS
  expect(env.AUDIT_GUIDE).toBe(
    `https://github.com/SocketDev/workflows/blob/${workflowSha}/README.md#fix-a-failed-check`,
  )
  expect(env.AUDIT_REVIEW).toContain('open a PR in SocketDev/workflows')
  expect(env.AUDIT_REVIEW).toContain('Keep private details out')
  expect(env.AUDIT_REVIEW).toContain('/reviewing-audits')
  expect(env.AUDIT_SKILL_GUIDE).toBe(
    `https://github.com/SocketDev/workflows/blob/${workflowSha}/.claude/skills/reviewing-audits/references/skill.md`,
  )
  expect(env.AUDIT_REVIEW).toContain(
    `https://github.com/SocketDev/workflows/blob/${workflowSha}/README.md#ask-for-an-exception`,
  )
  expect(workflowStep('Locate skill tools').run).toBe(workflowStep('Locate the scanner tools').run)
  expect(git(workspace, 'rev-parse', 'HEAD')).toBe(env.GITHUB_SHA)
  expect(git(tools, 'rev-parse', 'HEAD')).toBe(workflowSha)
  for (const dir of [workspace, tools]) {
    expect(git(dir, 'rev-parse', '--is-shallow-repository')).toBe('true')
    expect(git(dir, 'rev-list', '--count', 'HEAD')).toBe('1')
    expect(git(dir, 'for-each-ref', '--format=%(refname)')).toBe('')
  }
  expect(existsSync(path.join(tools, 'docs/unused.md'))).toBe(false)
  expect(existsSync(path.join(workspace, '.config/security-tools/skillspector.txt'))).toBe(true)
  expect(git(workspace, 'config', '--local', '--list')).not.toMatch(
    /extraheader|fixture:/i,
  )
  expect(
    readFileSync(path.join(tools, '.config/security-tools/skillspector.txt'), 'utf8'),
  ).toContain('tool==1')
  const args = scan()
  expect(args('python3.12')).toEqual(
    expect.arrayContaining([
      '--without-pip',
      '--require-hashes',
      'scripts/scanner_wheels.py',
      'zizmor',
      'jactionlint',
      '.config/security-tools/skillspector.txt',
    ]),
  )
  const workflow = '.github/workflows/build.yml'
  for (const scanner of ['jactionlint', 'zizmor']) {
    expect(args(scanner)[0]).toBe(workspace)
    expect(args(scanner)).toContain(workflow)
  }
  expect(args('zizmor').slice(args('zizmor').lastIndexOf(workspace))).toEqual([
    workspace,
    '--gh-token',
    'fixture',
    '--config',
    path.join(env.RUNNER_TEMP, 'reviewed.yml'),
    '--no-ignores',
    '--min-severity',
    'medium',
    '--format',
    'json-v1',
    '--',
    workflow,
    approved,
  ])
  expect(args('npm')[0]).toBe(tools)
  const config = path.join(env.RUNNER_TEMP, 'claude-config')
  expect(args('jactionlint')).toEqual(expect.arrayContaining([
    '--config-file', path.join(env.RUNNER_TEMP, 'jactionlint.yaml'), '--no-ignores',
  ]))
  expect(args('agentshield')).toEqual([tools, 'scan', '--path', config, '--format', 'json'])
  expect(readFileSync(path.join(config, 'CLAUDE.md'), 'utf8')).toBe(
    'Repository instructions',
  )
  expect(readdirSync(config)).toEqual(['CLAUDE.md'])
  const skillScanner = path.join(tools, 'scripts/scan-skills.py')
  expect(existsSync(skillScanner)).toBe(true)
  expect(args('python')).toEqual([
    workspace,
    '-I',
    '-B',
    skillScanner,
    path.join(env.RUNNER_TEMP, 'skill-files'),
    '--parallel',
  ])
  expect(readFileSync(path.join(env.RUNNER_TEMP, 'skill-files'), 'utf8')).toBe(
    'skills/sample skill/SKILL.md\0',
  )
})

test.each([
  ['parent', 'true', '--online=strict'],
  ['later', undefined, '--no-online'],
] as const)('diffs workflow inputs against the %s commit', async (base, online, flag) => {
  const { git, scan, outputs, baseSha, target } = await runner(
    { '.github/workflows/build.yml': 'name: Build' }, undefined, base,
  )
  expect(outputs.online).toBe(online)
  expect(git(target, 'cat-file', '-t', baseSha + '^{commit}')).toBe('commit')
  expect(git(target, 'for-each-ref', '--format=%(refname)')).toBe('')
  expect(scan()('jactionlint')).toContain(flag)
})

test('checks out only Claude inputs for a config-only scan', async () => {
  const inputs = [
    'CLAUDE.md',
    'packages/a b/CLAUDE.local.md',
    'packages/a/.mcp.json',
    'packages/a/.claude/hooks/pre',
    '.claude-plugin/plugin.json',
  ]
  const { target } = await runner({
    ...Object.fromEntries(inputs.map(name => [name, 'config'])),
    'src/unused.mts': 'unrelated source blob',
  })
  for (const file of inputs) {
    expect(existsSync(path.join(target, file))).toBe(true)
  }
  expect(existsSync(path.join(target, 'src/unused.mts'))).toBe(false)
})

test('retains the tracked destination of a Claude symlink', async () => {
  const { target } = await runner(
    { 'docs/guide.md': 'instructions' },
    { name: 'CLAUDE.md', target: 'docs/guide.md' },
  )
  const guide = readFileSync(path.join(target, 'CLAUDE.md'), 'utf8')
  expect(guide).toBe('instructions')
})

test('leaves an unrelated file out of a checkout with no scanner inputs', async () => {
  const { target } = await runner({ 'src/unused.mts': 'unrelated' })
  expect(readdirSync(target)).toEqual(['.git'])
})

function runAgentShield(root: string, projectionStatus = 0) {
  file(root, 'bin/node', `#!/bin/sh\necho 'private projection evidence' >&2\nexit ${projectionStatus}\n`, 0o755)
  return spawnSync('bash', ['-c', workflowStep('Scan Claude configuration').run], {
    cwd: root,
    encoding: 'utf8',
    env: {
      PATH: path.join(root, 'bin') + path.delimiter + process.env.PATH,
      GITHUB_REPOSITORY: 'SocketDev/workflows',
      GITHUB_WORKSPACE: root,
      GITHUB_SHA: 'c'.repeat(40),
      RUNNER_TEMP: root,
      WORKFLOW_TOOLS: repoRoot,
    },
  })
}

test.each([true, false])('AgentShield explains a failed scan without leaking evidence (valid=%s)', async valid => {
  const { root } = await temporaryRepo()
  const token = 'synthetic-credential'
  const counts = { filesScanned: 1, totalFindings: 1, critical: 1, high: 0, medium: 0, low: 0, info: 0 }
  const report = valid ? JSON.stringify({ summary: counts, evidence: token }) : `{${token}`
  file(root, '.config/security-tools/agentshield/node_modules/.bin/agentshield',
    `#!/bin/sh\necho '${report}'\necho '${token}' >&2\nexit 12\n`, 0o755)
  const result = runAgentShield(root)
  expect(result.stdout + result.stderr).not.toContain(token)
  expect(result.stderr).toMatch(/Scanner: ecc-agentshield \(\d+\.\d+\.\d+, projected Claude inputs\)/)
  expect(result.stderr).toContain(`Scanned commit: ${'c'.repeat(40)}`)
  expect(result.stderr).toContain('references/config.md')
  if (valid) {
    expect(result.status).toBe(12)
    expect(result.stderr).toContain('AgentShield could not finish (exit 12)')
    expect(JSON.parse(result.stdout)).toEqual(counts)
  } else {
    expect(result.status).not.toBe(0)
    expect(result.stderr).toContain('AgentShield did not produce a valid report')
  }
})

test('an AgentShield projection failure still shows how to reproduce', async () => {
  const { root } = await temporaryRepo()
  const result = runAgentShield(root, 7)
  expect(result.status).toBe(7)
  expect(result.stderr).not.toContain('private projection evidence')
  expect(result.stderr).toContain('Check the settings JSON, hook paths, and links')
  expect(result.stderr).toContain('AgentShield phase: Collect Claude files (exit 7)')
  expect(result.stderr).toContain(`Scanned commit: ${'c'.repeat(40)}`)
  expect(result.stderr).toContain('references/config.md')
})

test.each([0, 2])('the import scan keeps its own exit status (%s)', async importStatus => {
  const { root } = await temporaryRepo()
  mkdirSync(path.join(root, 'claude-config-imports'))
  const scanner = [
    '#!/bin/sh',
    'case "$3" in',
    `  *-imports) critical=${importStatus === 2 ? 1 : 0}; status=${importStatus};;`,
    '  *) critical=1; status=2;;',
    'esac',
    'printf \'{"summary":{"filesScanned":1,"totalFindings":1,"critical":%s,"high":0,"medium":0,"low":0,"info":0}}\\n\' "$critical"',
    'exit "$status"',
  ].join('\n')
  file(root, '.config/security-tools/agentshield/node_modules/.bin/agentshield', scanner, 0o755)
  file(root, 'bin/python3.12', '#!/bin/sh\ncase "$3" in *-imports) exit 2;; esac\n', 0o755)
  const result = runAgentShield(root)
  expect(result.status).toBe(importStatus)
  expect(result.stdout).toContain('Scanning imported AGENTS.md')
})
