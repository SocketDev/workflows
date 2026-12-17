import { execFile, execFileSync } from 'node:child_process'
import { createHash, generateKeyPairSync, verify } from 'node:crypto'
import { once } from 'node:events'
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import path from 'node:path'
import { promisify } from 'node:util'
import { expect, test } from 'vitest'
import { parse } from 'yaml'
import { repoRoot } from '../../../../scripts/paths/repo.mts'
import { temporaryRepo } from '../../../helpers/repo.mts'

const workflow = parse(readFileSync(
  path.join(repoRoot, '.github/workflows/weekly-scanner-updates.yml'),
  'utf8',
))
const steps: Array<{ name: string; run: string; uses?: string }> = workflow.jobs.update.steps
const run = promisify(execFile)

function step(name: string) {
  const match = steps.find(candidate => candidate.name === name)
  if (!match) throw new Error('Unknown workflow step: ' + name)
  return ['--noprofile', '--norc', '-eo', 'pipefail', '-c', match.run]
}

test('checks out the event commit without saving the checkout token', async () => {
  expect(steps.every(item => item.uses === undefined)).toBe(true)
  const { root } = await temporaryRepo()
  const source = path.join(root, 'upstream')
  const checkout = path.join(root, 'checkout')
  function git(cwd: string, ...args: string[]) {
    return execFileSync('git', args, { cwd, encoding: 'utf8' }).trim()
  }
  git(root, 'init', '-q', source)
  git(root, 'init', '-q', checkout)
  for (const value of ['event', 'later']) {
    writeFileSync(path.join(source, 'tracked'), value)
    git(source, 'add', 'tracked')
    git(source, '-c', 'user.name=Test', '-c', 'user.email=test@example.org', 'commit', '-qm', value)
  }
  const config = path.join(root, 'gitconfig')
  git(root, 'config', '-f', config, `url.file://${source}/.insteadOf`, 'https://github.com/fixture/workflows.git')
  const sha = git(source, 'rev-parse', 'HEAD^')
  await run('bash', step('Fetch the event commit'), {
    cwd: checkout,
    env: {
      ...process.env,
      GIT_CONFIG_GLOBAL: config,
      GITHUB_REPOSITORY: 'fixture/workflows',
      GITHUB_SHA: sha,
      GH_TOKEN: 'fixture-read-token',
    },
  })
  expect(git(checkout, 'rev-parse', 'HEAD')).toBe(sha)
  expect(git(checkout, 'rev-parse', '--is-shallow-repository')).toBe('true')
  expect(readFileSync(path.join(checkout, 'tracked'), 'utf8')).toBe('event')
  expect(git(checkout, 'config', '--local', '--list')).not.toContain('extraheader')
})

test('mints a signed App token for this repo and masks it before writing the output', async () => {
  const { root } = await temporaryRepo()
  const output = path.join(root, 'output')
  const { publicKey, privateKey } = generateKeyPairSync('rsa', { modulusLength: 2048 })
  const calls: Array<{ path: string | undefined; method: string | undefined; auth: string | undefined; body: string }> = []
  const server = createServer(async (request, response) => {
    let body = ''
    for await (const part of request) body += part
    calls.push({ path: request.url, method: request.method, auth: request.headers.authorization, body })
    response.setHeader('content-type', 'application/json')
    response.end(calls.length === 1 ? '{"id":42}' : '{"token":"fixture-scoped-token"}')
  })
  server.listen(0, '127.0.0.1')
  try {
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test server address')
    const { stdout } = await run('bash', step('Mint enterprise PR bot token'), {
      cwd: root,
      env: {
        ...process.env,
        APP_CLIENT_ID: 'fixture-client',
        APP_PRIVATE_KEY: privateKey.export({ type: 'pkcs8', format: 'pem' }).toString().replaceAll('\n', '\\n'),
        GITHUB_API_URL: `http://127.0.0.1:${address.port}`,
        GITHUB_REPOSITORY: 'fixture/workflows',
        GITHUB_OUTPUT: output,
      },
    })
    expect(calls).toHaveLength(2)
    expect(calls[0]).toMatchObject({ path: '/repos/fixture/workflows/installation', method: 'GET' })
    expect(calls[1]).toMatchObject({ path: '/app/installations/42/access_tokens', method: 'POST', auth: calls[0].auth })
    expect(JSON.parse(calls[1].body)).toEqual({
      repositories: ['workflows'],
      permissions: { contents: 'write', pull_requests: 'write' },
    })
    const [header, claims, signature] = (calls[0].auth ?? '').replace(/^Bearer /, '').split('.')
    expect(verify('RSA-SHA256', Buffer.from(header + '.' + claims), publicKey, Buffer.from(signature, 'base64url'))).toBe(true)
    const payload = JSON.parse(Buffer.from(claims, 'base64url').toString('utf8'))
    expect(payload.iss).toBe('fixture-client')
    expect(payload.exp - payload.iat).toBe(600)
    expect(stdout).toBe('::add-mask::fixture-scoped-token\n')
    expect(readFileSync(output, 'utf8')).toBe('token=fixture-scoped-token\n')
  } finally {
    server.close()
  }
})

test.each(['ready', 'missing'])('only pins a complete AgentShield update (%s)', async mode => {
  const { root, agentshield, manifest } = await temporaryRepo()
  const output = path.join(root, 'output')
  const tools = { 'ecc-agentshield': { version: '1.6.0' }, jactionlint: { version: '2.7.0' } }
  mkdirSync(agentshield, { recursive: true })
  mkdirSync(path.join(root, 'scripts/agentshield'), { recursive: true })
  writeFileSync(path.join(root, 'scanner-plan'), 'ecc-agentshield\n')
  writeFileSync(path.join(agentshield, 'package-lock.json'), 'lock')
  writeFileSync(manifest, JSON.stringify(tools))
  writeFileSync(output, '')
  writeFileSync(path.join(root, 'scripts/agentshield/package.sh'),
    mode === 'ready' ? 'printf archive > "$RUNNER_TEMP/agentshield.tar.gz"' : 'exit 0')
  const args = step('Verify scanner updates')
  // Stub the update and mark only the npm lock as changed. macOS Bash lacks mapfile.
  args[args.length - 1] = `
    gh() { :; }
    node() { :; }
    git() { [[ "$4" != .config/security-tools/agentshield/package-lock.json ]]; }
    if ! type mapfile >/dev/null 2>&1; then mapfile() { scanners=(ecc-agentshield); }; fi
  ` + args.at(-1)
  const job = run('bash', args, {
    cwd: root,
    env: { PATH: process.env.PATH, RUNNER_TEMP: root, GITHUB_OUTPUT: output, GITHUB_REPOSITORY: 'fixture/workflows' },
  })
  if (mode === 'missing') {
    await expect(job).rejects.toThrow()
    expect(JSON.parse(readFileSync(manifest, 'utf8'))).toEqual(tools)
    expect(readFileSync(output, 'utf8')).toBe('')
    return
  }
  await job
  expect(JSON.parse(readFileSync(manifest, 'utf8'))).toEqual({
    ...tools,
    'ecc-agentshield': {
      ...tools['ecc-agentshield'],
      archive: {
        lockSha256: createHash('sha256').update('lock').digest('hex'),
        archiveSha256: createHash('sha256').update('archive').digest('hex'),
      },
    },
  })
  expect(readFileSync(output, 'utf8')).toBe('ready=true\n')
})
