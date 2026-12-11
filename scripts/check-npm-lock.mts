import { readFileSync } from 'node:fs'
import path from 'node:path'

const exactVersion = /^\d+\.\d+\.\d+(?:-[\w.-]+)?(?:\+[\w.-]+)?$/

export function checkNpmLock(dir: string) {
  const read = (name: string) =>
    JSON.parse(readFileSync(path.join(dir, name), 'utf8'))
  const manifest = read('package.json')
  const lock = read('package-lock.json')
  if (lock.lockfileVersion !== 3 || !lock.packages?.['']) {
    throw new Error('Expected an npm v3 lockfile.')
  }
  for (const [name, version] of Object.entries({
    ...manifest.dependencies,
    ...manifest.devDependencies,
    ...manifest.overrides,
  })) {
    if (
      typeof version !== 'string' ||
      !exactVersion.test(version) ||
      lock.packages['node_modules/' + name]?.version !== version
    ) {
      throw new Error('Expected an exact locked version for ' + name)
    }
  }
  type Entry = {
    version: string
    resolved: string
    integrity: string
    deprecated?: string
  }
  for (const [location, entry] of Object.entries<Entry>(lock.packages)) {
    if (!location) continue
    const name = location.split('node_modules/').at(-1)!
    const tarball = name.split('/').at(-1) + '-' + entry.version + '.tgz'
    if (
      !exactVersion.test(entry.version) ||
      entry.resolved !==
        'https://registry.npmjs.org/' + name + '/-/' + tarball ||
      !/^sha512-[A-Za-z0-9+/]{86}==$/.test(entry.integrity) ||
      entry.deprecated ||
      (Object.hasOwn(manifest.overrides ?? {}, name) &&
        manifest.overrides[name] !== entry.version)
    ) {
      throw new Error(
        'Expected an active, hash-pinned npm registry tarball for ' + location,
      )
    }
  }
}

if (import.meta.main) checkNpmLock(process.argv[2])
