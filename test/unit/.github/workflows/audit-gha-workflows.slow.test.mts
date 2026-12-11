import { execFileSync } from 'node:child_process'
import {
  mkdirSync,
  readdirSync,
  readFileSync,
  realpathSync,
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

async function runner(targetFiles: Record<string, string>) {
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
    for (const [name, contents] of Object.entries(files))
      file(dir, name, contents)
    git(dir, 'add', '.')
    git(dir, 'commit', '-qm', 'fixture')
    const pinned = git(dir, 'rev-parse', 'HEAD')
    git(dir, 'commit', '--allow-empty', '-qm', 'later commit')
    return pinned
  }
  env.GITHUB_SHA = remote('consumer', targetFiles)
  const project = 'scripts/project-claude-files.mts'
  const installer = 'scripts/install-scanners.sh'
  const pin = 'tool==1 --hash=x # https://example.org/wheel.whl\n'
  const workflowSha = remote('workflows', {
    'scripts/check-npm-lock.mts': readFileSync(
      path.join(repoRoot, 'scripts/check-npm-lock.mts'),
      'utf8',
    ),
    'security-tools/package.json': readFileSync(
      path.join(repoRoot, 'security-tools/package.json'),
      'utf8',
    ),
    'security-tools/package-lock.json': readFileSync(
      path.join(repoRoot, 'security-tools/package-lock.json'),
      'utf8',
    ),
    [installer]: readFileSync(path.join(repoRoot, installer), 'utf8'),
    'security-tools/jactionlint.txt': pin,
    'security-tools/zizmor.txt': pin,
    [project]: readFileSync(path.join(repoRoot, project), 'utf8'),
    'security-tools/skillspector.txt': pin,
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
      '${{ steps.plan.outputs.linters }}': outputs.linters,
      '${{ github.token }}': 'fixture',
      '${{ job.workflow_sha }}': workflowSha,
      '${{ env.WORKFLOW_TOOLS }}': env.WORKFLOW_TOOLS,
    }
    const stepEnv = Object.fromEntries(
      Object.entries(step.env ?? {}).map(([k, v]) => [k, context[v] ?? v]),
    )
    execFileSync('bash', ['--noprofile', '--norc', '-euo', 'pipefail', '-c', step.run], {
      cwd:
        step['working-directory'] === '.'
          ? workspace
          : (context[step['working-directory'] ?? ''] ??
            path.join(workspace, 'target')),
      env: { ...env, ...stepEnv },
    })
  }
  run('Check out the event commit')
  run('Select scanners')
  Object.assign(
    outputs,
    Object.fromEntries(
      readFileSync(env.GITHUB_OUTPUT, 'utf8')
        .trim()
        .split('\n')
        .map((line) => line.split('=')),
    ),
  )
  run('Locate the scanner tools')
  env.WORKFLOW_TOOLS = readFileSync(env.GITHUB_ENV, 'utf8')
    .trim()
    .slice('WORKFLOW_TOOLS='.length)
  file(
    env.WORKFLOW_TOOLS,
    'security-tools/node_modules/.bin/agentshield',
    recorder,
    0o755,
  )
  function scan() {
    for (const name of [
      'Install workflow scanners',
      'Check workflow syntax',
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
  return { env, git, scan, workflowSha }
}

test('scans the consumer commit with the pinned workflow tools', async () => {
  const { env, git, scan, workflowSha } = await runner({
    '.github/workflows/build.yml': 'name: Build',
    'CLAUDE.md': 'Repository instructions',
    'skills/sample skill/SKILL.md': 'Sample skill',
    'security-tools/skillspector.txt': 'consumer file',
  })
  const workspace = path.join(env.GITHUB_WORKSPACE, 'target')
  const tools = env.WORKFLOW_TOOLS
  expect(git(workspace, 'rev-parse', 'HEAD')).toBe(env.GITHUB_SHA)
  expect(git(tools, 'rev-parse', 'HEAD')).toBe(workflowSha)
  expect(git(workspace, 'config', '--local', '--list')).not.toMatch(
    /extraheader|fixture:/i,
  )
  expect(
    readFileSync(path.join(tools, 'security-tools/skillspector.txt'), 'utf8'),
  ).toContain('tool==1')
  const args = scan()
  expect(args('python3.12')).toEqual(
    expect.arrayContaining([
      '--without-pip',
      '--require-hashes',
      'scripts/scanner_wheels.py',
      'zizmor',
      'jactionlint',
      'security-tools/skillspector.txt',
    ]),
  )
  const workflow = '.github/workflows/build.yml'
  for (const scanner of ['jactionlint', 'zizmor']) {
    expect(args(scanner)[0]).toBe(workspace)
    expect(args(scanner)).toContain(workflow)
  }
  expect(args('npm')[0]).toBe(tools)
  const config = path.join(env.RUNNER_TEMP, 'claude-config')
  expect(args('agentshield')).toEqual([tools, 'scan', '--path', config])
  expect(readFileSync(path.join(config, 'CLAUDE.md'), 'utf8')).toBe(
    'Repository instructions',
  )
  expect(readdirSync(config)).toEqual(['CLAUDE.md'])
  expect(args('python')).toEqual([
    workspace,
    '-I',
    '-B',
    path.join(tools, 'scripts/scan-skills.py'),
    path.join(env.RUNNER_TEMP, 'skill-files'),
  ])
  expect(readFileSync(path.join(env.RUNNER_TEMP, 'skill-files'), 'utf8')).toBe(
    'skills/sample skill/SKILL.md\0',
  )
})
