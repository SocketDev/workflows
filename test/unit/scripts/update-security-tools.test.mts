import { mkdirSync, readFileSync, writeFileSync, promises as fs } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { checkNpmLock } from '../../../scripts/check-npm-lock.mts'
import { npmFiles, repoPaths } from '../../../scripts/paths/repo.mts'
import { updateSecurityTools } from '../../../scripts/update-security-tools.mts'
import { temporaryRepo } from '../../helpers/repo.mts'

async function fixture(pins: Record<string, string>) {
  const paths = await temporaryRepo()
  await fs.mkdir(paths.agentshield, { recursive: true })
  const tools = Object.fromEntries(
    Object.entries(pins).map(([name, version]) => [name, { version }]),
  )
  await fs.writeFile(paths.manifest, JSON.stringify(tools))
  return paths
}

test('hashes the wheel and normalizes its name', async () => {
  const paths = await fixture({ 'example-tool': '1.2.3' })
  const hash =
    'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad'
  const file = 'example_tool-1.2.3-py3-none-any.whl'
  const url = 'https://files.pythonhosted.org/packages/' + file
  await updateSecurityTools(['example-tool'], paths, (command, args, cwd) => {
    if (
      command !== 'python3.12' ||
      args.includes('venv') ||
      args.includes('--python')
    )
      return
    if (args.includes('--report')) {
      const download_info = { url, archive_info: { hashes: { sha256: hash } } }
      writeFileSync(
        args[args.indexOf('--report') + 1],
        JSON.stringify({
          install: [{ download_info }],
        }),
      )
    } else {
      const wheels = path.resolve(cwd, args[args.indexOf('-d') + 1])
      mkdirSync(wheels)
      writeFileSync(path.join(wheels, file), 'abc')
    }
  })
  expect(await fs.readFile(paths.pythonLock('example-tool'), 'utf8')).toBe(
    `example-tool==1.2.3 --hash=sha256:${hash} # ${url}\n`,
  )
})

test('publishes npm files after integrity verification', async () => {
  const name = 'ecc-agentshield'
  const paths = await fixture({ [name]: '1.6.0' })
  await fs.writeFile(path.join(paths.agentshield, npmFiles.manifest), '{}')
  const lock = JSON.stringify({
    lockfileVersion: 3,
    packages: {
      '': { dependencies: { [name]: '1.6.0' } },
      ['node_modules/' + name]: {
        version: '1.6.0',
        resolved:
          'https://registry.npmjs.org/ecc-agentshield/-/ecc-agentshield-1.6.0.tgz',
        integrity: 'sha512-' + Buffer.alloc(64).toString('base64'),
      },
    },
  })
  function install(_cmd: string, args: string[], cwd: string) {
    if (args[0] === 'install')
      writeFileSync(path.join(cwd, npmFiles.lock), lock)
  }
  await expect(
    updateSecurityTools([name], paths, (cmd, args, cwd) => {
      if (args[0] === 'ci') throw new Error('integrity mismatch')
      install(cmd, args, cwd)
    }),
  ).rejects.toThrow('integrity mismatch')
  expect(await fs.readdir(paths.agentshield)).toEqual([npmFiles.manifest])
  await updateSecurityTools([name], paths, install)
  expect(readFileSync(path.join(paths.agentshield, npmFiles.lock), 'utf8')).toBe(lock)
  expect(
    JSON.parse(readFileSync(path.join(paths.agentshield, npmFiles.manifest), 'utf8'))
      .dependencies,
  ).toEqual({ [name]: '1.6.0' })
})

test('keeps existing locks when the next tool is too new', async () => {
  const npm = 'ecc-agentshield'
  const paths = await fixture({ [npm]: '1.6.0', zizmor: '1.33.1' })
  const pkg = path.join(paths.agentshield, npmFiles.manifest)
  const lock = path.join(paths.agentshield, npmFiles.lock)
  const previous = await fs.readFile(
    path.join(repoPaths().agentshield, npmFiles.manifest),
    'utf8',
  )
  const validLock = await fs.readFile(
    path.join(repoPaths().agentshield, npmFiles.lock),
    'utf8',
  )
  await fs.writeFile(pkg, previous)
  await fs.writeFile(lock, 'previous lock')

  const cutoff = '2026-12-04T12:00:00.000Z'
  const now = Date.parse('2026-12-11T12:00:00.000Z')
  function execute(command: string, args: string[], cwd: string) {
    if (command === 'npm' && args[0] === 'install') {
      expect(args).toContain('--before=' + cutoff)
      writeFileSync(path.join(cwd, npmFiles.lock), validLock)
    } else if (path.basename(command).startsWith('uv')) {
      expect(args[args.indexOf('--exclude-newer') + 1]).toBe(cutoff)
      throw new Error('No eligible release')
    }
  }
  await expect(
    updateSecurityTools([npm, 'zizmor'], paths, execute, now),
  ).rejects.toThrow('No eligible release')
  expect(await fs.readFile(pkg, 'utf8')).toBe(previous)
  expect(await fs.readFile(lock, 'utf8')).toBe('previous lock')
  expect((await fs.readdir(paths.agentshield)).sort()).toEqual(
    Object.values(npmFiles).sort(),
  )
})

test('rejects unknown tools and non-exact pins', async () => {
  const paths = await fixture({
    jactionlint: '2.7.0',
    zizmor: 'latest',
    '../other': '1.0.0',
  })
  await expect(updateSecurityTools(['../other'], paths)).rejects.toThrow(
    'tool names',
  )
  await expect(updateSecurityTools(['unknown'], paths)).rejects.toThrow(
    'tool names',
  )
  const update = updateSecurityTools(['jactionlint', 'zizmor'], paths, () => {
    throw new Error('Started a download before validating both pins.')
  })
  await expect(update).rejects.toThrow('exact version')
})

const paths = repoPaths()
const tools: Record<string, { version: string }> = JSON.parse(readFileSync(paths.manifest, 'utf8'))
test('the manifest lists all four scanners', () => {
  expect(Object.keys(tools).sort()).toEqual(['ecc-agentshield', 'jactionlint', 'skillspector', 'zizmor'])
})

for (const [name, { version }] of Object.entries(tools)) {
  test(`${name} matches its committed pin and integrity hashes`, () => {
    if (name === 'ecc-agentshield') {
      const pkg = JSON.parse(
        readFileSync(path.join(paths.agentshield, npmFiles.manifest), 'utf8'),
      )
      const { packages } = JSON.parse(
        readFileSync(path.join(paths.agentshield, npmFiles.lock), 'utf8'),
      )
      expect(pkg.dependencies[name]).toBe(version)
      expect(packages['node_modules/' + name].version).toBe(version)
      for (const [location, entry] of Object.entries(packages)) {
        if (location)
          expect((entry as { integrity: string }).integrity).toMatch(
            /^sha512-[A-Za-z0-9+/]{86}==$/,
          )
      }
    } else {
      const lines = readFileSync(paths.pythonLock(name), 'utf8')
        .trim()
        .split('\n')
      expect(
        lines.some((line) => line.startsWith(`${name}==${version} --hash=`)),
      ).toBe(true)
      for (const line of lines) {
        const [requirement, url] = line.split(' # ')
        expect(new URL(url).origin).toBe('https://files.pythonhosted.org')
        expect(requirement).toMatch(/^[\w.-]+==\S+ --hash=sha256:[a-f0-9]{64}$/)
      }
    }
  })
}

test('requires exact registry versions and SHA-512 in both npm locks', async () => {
  for (const dir of [paths.root, paths.agentshield]) checkNpmLock(dir)
  const { root } = await temporaryRepo()
  const location = 'node_modules/sample'
  const entry = {
    version: '1.0.0',
    resolved: 'https://registry.npmjs.org/sample/-/sample-1.0.0.tgz',
    integrity: 'sha512-' + Buffer.alloc(64).toString('base64'),
  }
  writeFileSync(
    path.join(root, 'package.json'),
    JSON.stringify({ dependencies: { sample: entry.version } }),
  )
  for (const change of [
    { integrity: '' },
    { resolved: 'file:sample.tgz' },
    { deprecated: 'Use the replacement' },
    { version: '^1.0.0' },
  ]) {
    writeFileSync(
      path.join(root, 'package-lock.json'),
      JSON.stringify({
        lockfileVersion: 3,
        packages: { '': {}, [location]: { ...entry, ...change } },
      }),
    )
    expect(() => checkNpmLock(root)).toThrow()
  }
})
