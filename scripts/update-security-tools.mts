import { execFileSync } from 'node:child_process'
import { createHash } from 'node:crypto'
import { promises as fs } from 'node:fs'
import path from 'node:path'
import { checkNpmLock } from './check-npm-lock.mts'
import { npmFiles, repoPaths, repoRoot } from './paths/repo.mts'

export const releaseAgeMs = 7 * 24 * 60 * 60 * 1000

export const pythonWheelPlatforms = [
  ...Array.from({ length: 32 }, (_, index) => `manylinux_2_${36 - index}_x86_64`),
  'manylinux2014_x86_64',
  'manylinux2010_x86_64',
  'manylinux1_x86_64',
]

function run(cmd: string, args: string[], cwd: string) {
  execFileSync(cmd, args, { cwd, stdio: 'inherit' })
}

async function lockPython(
  name: string,
  version: string,
  cutoff: string,
  cwd: string,
  paths: ReturnType<typeof repoPaths>,
  execute: typeof run,
) {
  const input = path.join(cwd, 'input.in')
  const resolved = path.join(cwd, 'resolved.txt')
  const wheels = path.join(cwd, 'wheels')
  await fs.writeFile(input, `${name}==${version}\n`)
  // Use the same hash-pinned resolver on each maintainer's machine.
  const resolver = path.join(cwd, 'resolver')
  execute('python3.12', ['-I', '-m', 'venv', '--without-pip', resolver], cwd)
  execute(
    'python3.12',
    [
      '-I',
      '-m',
      'pip',
      '--isolated',
      '--python',
      resolver,
      'install',
      '--no-deps',
      '--only-binary=:all:',
      '--require-hashes',
      '--disable-pip-version-check',
      '-r',
      path.join(repoRoot, '.config/security-tools/uv-requirements.txt'),
    ],
    cwd,
  )
  const uv = process.platform === 'win32' ? 'Scripts/uv.exe' : 'bin/uv'
  execute(
    path.join(resolver, uv),
    [
      '--no-config',
      'pip',
      'compile',
      '--exclude-newer',
      cutoff,
      '--python-version',
      '3.12',
      '--python-platform',
      'x86_64-manylinux_2_36',
      '--only-binary',
      ':all:',
      '--generate-hashes',
      '--no-header',
      '--no-annotate',
      '--quiet',
      input,
      '-o',
      resolved,
    ],
    cwd,
  )
  const options = [
    '--quiet',
    '--no-deps',
    '--require-hashes',
    '--only-binary=:all:',
    '--python-version',
    '3.12',
    '--implementation',
    'cp',
    '--abi',
    'cp312',
    '--abi',
    'abi3',
    '--abi',
    'none',
    ...pythonWheelPlatforms.flatMap(platform => ['--platform', platform]),
    '-r',
    resolved,
  ]
  const report = path.join(cwd, 'report.json')
  const pip = ['-I', '-m', 'pip', '--isolated']
  execute(
    'python3.12',
    [
      ...pip,
      'install',
      '--dry-run',
      '--ignore-installed',
      '--report',
      report,
      ...options,
    ],
    cwd,
  )
  execute('python3.12', [...pip, 'download', ...options, '-d', wheels], cwd)

  type Candidate = {
    download_info: { url: string; archive_info: { hashes: { sha256: string } } }
  }
  const { install }: { install: Candidate[] } = JSON.parse(
    await fs.readFile(report, 'utf8'),
  )
  const urls = new Map(
    install.map(
      ({ download_info: info }) =>
        [info.archive_info.hashes.sha256, info.url] as const,
    ),
  )
  const lines = []
  for (const file of await fs.readdir(wheels)) {
    const [distribution, release] = file.split('-')
    const bytes = await fs.readFile(path.join(wheels, file))
    const sha256 = createHash('sha256').update(bytes).digest('hex')
    const packageName = distribution.replaceAll('_', '-')
    const url = new URL(urls.get(sha256) ?? 'about:blank')
    if (
      url.origin !== 'https://files.pythonhosted.org' ||
      path.posix.basename(url.pathname) !== file
    ) {
      throw new Error(`Expected a matching PyPI download URL for ${file}.`)
    }
    lines.push(`${packageName}==${release} --hash=sha256:${sha256} # ${url}`)
  }
  await fs.writeFile(paths.pythonLock(name), lines.sort().join('\n') + '\n')
}

async function lockAgentShield(
  name: string,
  version: string,
  cutoff: string,
  cwd: string,
  paths: ReturnType<typeof repoPaths>,
  execute: typeof run,
  overrides: Record<string, string>,
) {
  const pkg = {
    name: 'workflow-security-tools',
    private: true,
    dependencies: { [name]: version },
    overrides,
  }
  await fs.writeFile(
    path.join(cwd, npmFiles.manifest),
    JSON.stringify(pkg, null, 2) + '\n',
  )
  const flags = ['--ignore-scripts', '--no-audit', '--no-fund']
  const before = '--before=' + cutoff
  execute('npm', ['install', '--package-lock-only', before, ...flags], cwd)
  // Verify the tarballs before copying either file into the repository.
  checkNpmLock(cwd)
  execute('npm', ['ci', ...flags], cwd)
  await fs.mkdir(paths.agentshield)
  for (const file of Object.values(npmFiles)) {
    await fs.copyFile(path.join(cwd, file), path.join(paths.agentshield, file))
  }
}

export async function updateSecurityTools(
  names: string[],
  paths = repoPaths(),
  execute = run,
  now = Date.now(),
) {
  const manifest: Record<string, { version: string }> = JSON.parse(
    await fs.readFile(paths.manifest, 'utf8'),
  )
  const supported = (name: string) =>
    /^[a-z0-9][a-z0-9.-]*$/.test(name) && Object.hasOwn(manifest, name)
  if (!names.length || !names.every(supported)) {
    const manifestPath = path.relative(paths.root, paths.manifest)
    throw new Error(`Pass one or more tool names from ${manifestPath}.`)
  }
  for (const name of names) {
    const version = manifest[name]?.version
    if (typeof version !== 'string' || !/^\d+\.\d+\.\d+$/.test(version)) {
      throw new Error(`Expected an exact version for ${name}.`)
    }
  }
  // Apply the same seven-day cutoff to all direct and transitive packages.
  const cutoff = new Date(now - releaseAgeMs).toISOString()
  const staging = await fs.mkdtemp(path.join(paths.locks, '.update-'))
  const staged = repoPaths(staging)
  const selected = new Set(names)
  try {
    await fs.mkdir(staged.locks, { recursive: true })
    for (const name of selected) {
      const cwd = await fs.mkdtemp(path.join(staging, 'tool-'))
      if (name === 'ecc-agentshield') {
        const source = JSON.parse(
          await fs.readFile(path.join(paths.agentshield, npmFiles.manifest), 'utf8'),
        )
        await lockAgentShield(
          name,
          manifest[name].version,
          cutoff,
          cwd,
          staged,
          execute,
          source.overrides ?? {},
        )
      } else {
        await lockPython(name, manifest[name].version, cutoff, cwd, staged, execute)
      }
    }
    // Publish only after every selected scanner has resolved and verified.
    for (const name of selected) {
      if (name === 'ecc-agentshield') {
        for (const file of Object.values(npmFiles)) {
          await fs.rename(path.join(staged.agentshield, file), path.join(paths.agentshield, file))
        }
      } else {
        await fs.rename(staged.pythonLock(name), paths.pythonLock(name))
      }
    }
  } finally {
    await fs.rm(staging, { recursive: true, force: true })
  }
}

if (import.meta.main) await updateSecurityTools(process.argv.slice(2))
