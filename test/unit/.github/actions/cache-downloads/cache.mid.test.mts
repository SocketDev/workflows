import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import { createServer, type IncomingMessage } from 'node:http'
import path from 'node:path'
import { promisify } from 'node:util'
import { expect, onTestFinished, test } from 'vitest'
import { repoRoot } from '../../../../../scripts/paths/repo.mts'
import { temporaryRepo } from '../../../../helpers/repo.mts'

const execute = promisify(execFile)
const action = path.join(repoRoot, '.github/actions/cache-downloads/main.cjs')
const sha = (data: Buffer) => createHash('sha256').update(data).digest('hex')

async function body(req: IncomingMessage) {
  const chunks: Buffer[] = []
  for await (const chunk of req) chunks.push(chunk)
  return Buffer.concat(chunks)
}

async function cacheService() {
  const blobs = new Map<string, Buffer>()
  const finalized = new Set<string>()
  const methods: string[] = []
  const server = createServer(async (req, res) => {
    const url = new URL(req.url!, base)
    if (url.pathname.startsWith('/blob/')) {
      const key = url.pathname.slice('/blob/'.length)
      if (req.headers.authorization) {
        res.writeHead(403).end()
      } else if (req.method === 'PUT') {
        blobs.set(key, await body(req))
        res.writeHead(201).end()
      } else {
        res.end(blobs.get(key))
      }
      return
    }
    if (req.headers.authorization !== 'Bearer fixture') {
      res.writeHead(401).end()
      return
    }
    const endpoint = '/twirp/github.actions.results.api.v1.CacheService/'
    if (req.method !== 'POST' || !url.pathname.startsWith(endpoint)) {
      res.writeHead(404).end()
      return
    }
    const method = url.pathname.slice(endpoint.length)
    methods.push(method)
    const { key, size_bytes } = JSON.parse((await body(req)).toString())
    const blob = base + '/blob/' + key
    switch (method) {
      case 'GetCacheEntryDownloadURL':
        res.end(
          JSON.stringify({
            ok: finalized.has(key),
            matched_key: key,
            signed_download_url: blob,
          }),
        )
        break
      case 'CreateCacheEntry':
        res.end(JSON.stringify({ ok: true, signed_upload_url: blob }))
        break
      case 'FinalizeCacheEntryUpload': {
        const ok = blobs.get(key)?.length === Number(size_bytes)
        if (ok) finalized.add(key)
        res.end(JSON.stringify({ ok }))
        break
      }
      default:
        res.writeHead(404).end()
    }
  })
  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('Expected TCP')
  const base = 'http://127.0.0.1:' + address.port
  onTestFinished(
    () => new Promise<void>((resolve) => server.close(() => resolve())),
  )
  return { base, blobs, methods }
}

test('only fresh public action manifests pinned by SHA survive a cache round trip', { timeout: 30_000 }, async () => {
  const { root } = await temporaryRepo()
  const { base, blobs } = await cacheService()
  const directory = path.join(root, 'policy-cache/jactionlint')
  const repo = 'https://api.github.com/repos/example/action'
  const url = repo + '/contents/sub/action.yml?ref=' + 'a'.repeat(40)
  const shared = new Date().toISOString()
  const name = (uri: string, slot = 'shared') =>
    sha(Buffer.from('api.github.com|' + slot + '\0' + uri)).slice(0, 32) + '.json'
  const entry = { url, status: 200, shared, fetched: shared, body: 'e30=' }
  const fixtures = [
    entry,
    { ...entry, url: repo + '/tags' },
    { ...entry, url: repo },
    { ...entry, url: 'https://api.github.com/advisories' },
    { ...entry, url: url.replace(/a{40}$/, 'main') },
    { ...entry, url: url.replace('sub/', ''), status: 404 },
    { ...entry, url: url.replace('sub/', 'old/'), shared: '2020-01-01T00:00:00Z' },
    { ...entry, url: url.replace('sub/', 'private/'), shared: undefined },
  ]
  await fs.mkdir(directory, { recursive: true })
  for (const fixture of fixtures) {
    await fs.writeFile(path.join(directory, name(fixture.url)), JSON.stringify(fixture))
  }
  await fs.writeFile(path.join(directory, name(url, 'token:private')), JSON.stringify(entry))
  await fs.writeFile(path.join(directory, 'bad.json'), '{')
  await fs.writeFile(path.join(root, 'gh'), '#!/bin/sh\ncat "$RUNNER_TEMP/listing"\n', { mode: 0o755 })
  async function run(mode: string, extra: Record<string, string> = {}) {
    // Freeze the cache bucket so a five-minute boundary cannot split the test.
    const script = path.join(path.dirname(action), 'cache.py')
    await execute(process.env.AUDIT_PYTHON || 'python3.12', ['-I', '-B', '-S', '-c',
      'import runpy, sys, time; time.time = lambda: 300; runpy.run_path(sys.argv[1], run_name="__main__")',
      script,
    ], {
      env: {
        AUDIT_PYTHON: process.env.AUDIT_PYTHON,
        INPUT_MODE: mode, RUNNER_TEMP: root, WORKFLOW_TOOLS: repoRoot,
        ACTIONS_RESULTS_URL: base, ACTIONS_RUNTIME_TOKEN: 'fixture',
        GITHUB_REPOSITORY_ID: '123', LINTERS: 'jactionlint',
        PATH: root + path.delimiter + process.env.PATH,
        GITHUB_REPOSITORY: 'SocketDev/example', ONLINE: 'true',
        GITHUB_EVENT_NAME: mode === 'save' ? 'push' : 'pull_request',
        GITHUB_REF: 'refs/heads/main', DEFAULT_BRANCH: 'main', AUDIT_BASE_REF: 'main',
        ...extra,
      },
    })
  }
  await fs.writeFile(path.join(root, 'linter-wheels-hit'), '')
  await run('save', { GITHUB_EVENT_NAME: 'pull_request' })
  await run('save', { GITHUB_REF: 'refs/heads/topic' })
  await run('save', { ONLINE: '' })
  expect(blobs.size).toBe(0)
  await run('save')
  expect(blobs.size).toBe(1)
  await fs.rename(directory, directory + '-old')
  const [[key, bytes]] = blobs
  await fs.writeFile(path.join(root, 'listing'), JSON.stringify({
    actions_caches: [{ ref: 'refs/heads/main', key, version: sha(bytes) }],
  }))
  await run('restore', { AUDIT_BASE_REF: 'topic' })
  await expect(fs.stat(directory)).rejects.toMatchObject({ code: 'ENOENT' })
  blobs.set(key, Buffer.from('{}'))
  await run('restore')
  blobs.set(key, bytes)
  await expect(fs.stat(directory)).rejects.toMatchObject({ code: 'ENOENT' })
  await run('restore')
  expect(await fs.readdir(directory)).toEqual([name(url)])
  expect(JSON.parse(await fs.readFile(path.join(directory, name(url)), 'utf8'))).toEqual(entry)
})

test('restores downloads only after verifying their hashes', { timeout: 30_000 }, async () => {
  const { root, locks } = await temporaryRepo()
  const { base, blobs, methods } = await cacheService()
  const node = 'node-v26.15.0-linux-x64.tar.xz'
  const wheel = 'zizmor-1.33.1-py3-none-any.whl'
  const nodeBytes = Buffer.from('sample node archive')
  const wheelBytes = Buffer.from('sample wheel')
  const archive = 'zizmor.tar.gz'
  const archiveBytes = Buffer.from('sample zizmor archive')
  await fs.mkdir(locks, { recursive: true })
  await fs.writeFile(
    path.join(locks, 'zizmor.txt'),
    `zizmor==1.33.1 --hash=sha256:${sha(wheelBytes)} # https://files.pythonhosted.org/packages/${wheel}\n`,
  )
  async function run(
    mode: string,
    temp: string,
    cacheMode = 'write',
    selection: Record<string, string> = {},
  ) {
    await fs.mkdir(temp, { recursive: true })
    return execute(process.execPath, [action], {
      env: {
        PATH: process.env.PATH,
        AUDIT_PYTHON: process.env.AUDIT_PYTHON,
        INPUT_MODE: mode,
        // The action must ignore local interpreter settings on every run.
        PYTHONHOME: path.join(root, 'missing-python-home'),
        ACTIONS_CACHE_MODE: cacheMode,
        RUNNER_TEMP: temp,
        WORKFLOW_TOOLS: root,
        LINTERS: 'zizmor',
        NODE_ARCHIVE: node,
        NODE_SHA256: sha(nodeBytes),
        ZIZMOR_SHA256: sha(archiveBytes),
        ACTIONS_RUNTIME_TOKEN: 'fixture',
        ACTIONS_RESULTS_URL: base + '/runner/',
        GITHUB_OUTPUT: path.join(root, 'output'),
        ...selection,
      },
    })
  }

  const cold = path.join(root, 'cold')
  await run('restore', cold, 'write-only')
  expect(methods).toEqual([])
  const output = path.join(root, 'output')
  expect(await fs.readFile(output, 'utf8')).toBe('save=true\n')
  await fs.unlink(output)
  await run('restore', cold, 'read')
  expect(await fs.readdir(cold)).toEqual([])
  await fs.writeFile(path.join(cold, node), nodeBytes)
  await fs.writeFile(path.join(cold, archive), archiveBytes)
  await fs.mkdir(path.join(cold, 'linter-wheels'))
  await fs.writeFile(path.join(cold, 'linter-wheels', wheel), wheelBytes)
  methods.length = 0
  await run('save', cold, 'read')
  expect(methods).toEqual([])
  await run('save', cold, 'write-only')
  expect(blobs.size).toBe(3)

  const warm = path.join(root, 'warm')
  await run('restore', warm)
  await expect(fs.stat(output)).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await fs.readFile(path.join(warm, node))).toEqual(nodeBytes)
  expect(await fs.readFile(path.join(warm, 'linter-wheels', wheel))).toEqual(
    wheelBytes,
  )

  expect(await fs.readFile(path.join(warm, archive))).toEqual(archiveBytes)

  // An installed bulk build needs no zizmor wheel.
  const bulk = path.join(root, 'bulk')
  await run('restore', bulk, 'read', { ZIZMOR_READY: 'true' })
  expect(await fs.readdir(bulk)).not.toContain('linter-wheels')

  // The audit looks for the archive before it requests wheels. A pin alone
  // does not cover an outage. A verified archive hit does.
  const wheelOnly = { NODE_ARCHIVE: '', ZIZMOR_SHA256: '' }
  const archiveOnly = { NODE_ARCHIVE: '', LINTERS: '' }
  const retry = path.join(root, 'retry')
  await run('restore', retry, 'read', { ...archiveOnly, ZIZMOR_SHA256: sha(Buffer.from('missing')) })
  await run('restore', retry, 'read', wheelOnly)
  expect(await fs.readFile(path.join(retry, 'linter-wheels', wheel))).toEqual(wheelBytes)
  const recovered = path.join(root, 'recovered')
  await run('restore', recovered, 'read', archiveOnly)
  await run('restore', recovered, 'read', wheelOnly)
  expect(await fs.readdir(recovered)).toContain('zizmor-hit')
  expect(await fs.readdir(recovered)).not.toContain('linter-wheels')

  // Once the updater changes the lock, the old archive stays out of the job.
  const updated = path.join(root, 'updated')
  await run('restore', updated, 'read', { ZIZMOR_SHA256: '' })
  expect(await fs.readdir(updated)).not.toContain(archive)

  // A later SkillSpector miss must preserve the early linter hit.
  const skillWheel = 'skillspector-1-py3-none-any.whl'
  await fs.writeFile(
    path.join(locks, 'skillspector.txt'),
    `skillspector==1 --hash=sha256:${sha(wheelBytes)} # https://files.pythonhosted.org/packages/${skillWheel}\n`,
  )
  const staged = path.join(root, 'staged')
  await run('restore', staged, 'write', { NODE_ARCHIVE: '' })
  expect((await fs.readdir(staged)).sort()).toEqual([
    'linter-wheels',
    'linter-wheels-hit',
    'zizmor-hit',
    archive,
  ])
  await run('restore', staged, 'write', { LINTERS: '', ZIZMOR_SHA256: '', SKILLSPECTOR: 'true' })
  await fs.mkdir(path.join(staged, 'skill-wheels'))
  await fs.writeFile(path.join(staged, 'skill-wheels', skillWheel), wheelBytes)
  methods.length = 0
  await run('save', staged, 'write', { SKILLSPECTOR: 'true' })
  expect(methods).toEqual(['CreateCacheEntry', 'FinalizeCacheEntryUpload'])
  await run('restore', warm, 'read', { LINTERS: '', ZIZMOR_SHA256: '', SKILLSPECTOR: 'true' })
  expect(
    await fs.readFile(path.join(warm, 'skill-wheels', skillWheel)),
  ).toEqual(wheelBytes)

  // The alternate platform name has the same length and identical wheel bytes.
  const alternate = wheel.replace('any.whl', 'win.whl')
  const key = [...blobs.keys()].find((name) => name.startsWith('socket-'))!
  const original = blobs.get(key)!
  blobs.set(
    key,
    Buffer.from(
      original.toString('latin1').replaceAll(wheel, alternate),
      'latin1',
    ),
  )
  const renamed = path.join(root, 'renamed')
  await run('restore', renamed)
  await expect(
    fs.stat(path.join(renamed, 'linter-wheels')),
  ).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await fs.readFile(path.join(renamed, node))).toEqual(nodeBytes)

  await fs.rename(
    path.join(cold, 'linter-wheels', wheel),
    path.join(cold, 'linter-wheels', alternate),
  )
  methods.length = 0
  await fs.writeFile(path.join(cold, 'node-hit'), '')
  await fs.writeFile(path.join(cold, archive), 'damaged')
  await run('save', cold)
  expect(methods).toEqual([])

  for (const key of blobs.keys()) blobs.set(key, Buffer.from('damaged'))
  const invalid = path.join(root, 'invalid')
  await run('restore', invalid)
  expect(await fs.readdir(invalid)).toEqual([])
})

test('only the default branch can supply a receipt for the exact base', { timeout: 30_000 }, async () => {
  const { root } = await temporaryRepo()
  const { base, blobs, methods } = await cacheService()
  const target = path.join(root, 'target')
  const input = path.join(root, 'skill-files')
  const output = path.join(root, 'output')
  const calls = path.join(root, 'calls')
  await fs.mkdir(path.join(target, 'skill'), { recursive: true })
  await fs.writeFile(path.join(target, 'skill/SKILL.md'), 'example')
  await fs.writeFile(path.join(root, 'gh'), [
    '#!/bin/sh',
    'case "$2" in',
    '  */actions/caches?ref=refs%2Fheads%2Fmain* ) cat "$RUNNER_TEMP/listing" ;;',
    '  *) echo called >> "$RUNNER_TEMP/calls"; exit 1 ;;',
    'esac',
  ].join('\n'), { mode: 0o755 })
  async function git(...args: string[]) {
    const { stdout } = await execute('git', ['-c', 'user.name=Test', '-c', 'user.email=test@example.org',
      '-c', 'commit.gpgsign=false', ...args], { cwd: target })
    return stdout.trim()
  }
  await git('init', '-q')
  await git('add', '.')
  await git('commit', '-qm', 'base')
  const commit = await git('rev-parse', 'HEAD')
  const env = {
    PATH: root + path.delimiter + process.env.PATH,
    AUDIT_PYTHON: process.env.AUDIT_PYTHON,
    RUNNER_TEMP: root, WORKFLOW_TOOLS: repoRoot, GITHUB_WORKSPACE: root,
    GITHUB_OUTPUT: output, GITHUB_REPOSITORY: 'SocketDev/example',
    GITHUB_REPOSITORY_ID: '123', GITHUB_RUN_ID: '99', AUDIT_BASE_SHA: commit,
    AUDIT_BASE_REF: 'refs/heads/main', DEFAULT_BRANCH: 'main',
    WORKFLOW_SHA: 'a'.repeat(40), ImageVersion: '20261216',
    ACTIONS_RUNTIME_TOKEN: 'fixture', ACTIONS_RESULTS_URL: base,
    GITHUB_SHA: commit, GITHUB_REF: 'refs/heads/main',
  }
  async function run(mode: string, extra: Record<string, string> = {}) {
    await fs.writeFile(output, '')
    await fs.writeFile(calls, '')
    await fs.writeFile(input, 'skill/SKILL.md\0')
    await execute(process.execPath, [action], {
      env: { ...env, INPUT_MODE: mode, GITHUB_EVENT_NAME: 'merge_group', ...extra },
    })
    return fs.readFile(output, 'utf8')
  }
  const full = await run('select-skills', { GITHUB_EVENT_NAME: 'push' })
  const receipt = full.match(/^receipt=(.+)$/m)![1]
  const push = { SKILL_RECEIPT: receipt, GITHUB_EVENT_NAME: 'push' }
  await run('save-coverage', { ...push, GITHUB_EVENT_NAME: 'pull_request' })
  await run('save-coverage', { ...push, GITHUB_REF: 'refs/heads/other' })
  await run('save-coverage', { ...push, ACTIONS_CACHE_MODE: 'none' })
  expect(methods).toEqual([])
  await run('save-coverage', push)
  expect(blobs.size).toBe(1)
  const [key] = blobs.keys()
  async function listing(ref: string) {
    const version = sha(Buffer.from('1'))
    await fs.writeFile(path.join(root, 'listing'), JSON.stringify({
      actions_caches: [{ ref, key, version }],
    }))
  }
  await listing('refs/pull/42/merge')
  expect(await run('select-skills')).toContain('scan=true')
  expect(await fs.readFile(calls, 'utf8')).toBe('called\n')
  await listing('refs/heads/main')
  expect(await run('select-skills', { AUDIT_BASE_REF: 'other' })).toContain('scan=true')
  await git('switch', '-qc', 'change')
  await git('commit', '--allow-empty', '-qm', 'head')
  await git('switch', '--detach', commit)
  await git('merge', '--no-ff', '-qm', 'merge', 'change')
  expect(await run('select-skills', { GITHUB_EVENT_NAME: 'pull_request' })).not.toContain('scan=true')
  expect(await run('select-skills')).not.toContain('scan=true')
  expect(await fs.readFile(calls, 'utf8')).toBe('')
  expect(await fs.readFile(input, 'utf8')).toBe('')
  for (const extra of [
    { ACTIONS_CACHE_MODE: 'none' }, { ACTIONS_RESULTS_URL: 'http://127.0.0.1:1' },
    { GITHUB_REPOSITORY_ID: '456' }, { ImageVersion: 'new' }, { WORKFLOW_SHA: 'b'.repeat(40) },
    { ACTIONS_CACHE_MODE: 'write-only' },
  ] as Record<string, string>[]) {
    expect(await run('select-skills', extra)).toContain('scan=true')
    expect(await fs.readFile(calls, 'utf8')).toBe('called\n')
  }
  methods.length = 0
  expect(await run('select-skills', { SOCKET_LIVE_OSV: 'true' })).toContain('scan=true')
  expect(methods).toEqual([])
  await fs.writeFile(path.join(target, 'skill/SKILL.md'), 'changed')
  await git('commit', '-qam', 'change skill')
  expect(await run('select-skills')).toContain('scan=true')
  expect(methods).toEqual([])
  const next = await git('rev-parse', 'HEAD')
  expect(await run('select-skills', { AUDIT_BASE_SHA: next })).toContain('scan=true')
  for (const blob of blobs.values()) blob[0] ^= 1
  await git('restore', '--source=' + commit, '--staged', '--worktree', 'skill/SKILL.md')
  await git('commit', '-qm', 'restore skill')
  expect(await run('select-skills')).toContain('scan=true')
  expect(await fs.readFile(calls, 'utf8')).toBe('called\n')
})
