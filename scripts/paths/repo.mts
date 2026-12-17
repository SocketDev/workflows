import path from 'node:path'

export const repoRoot = path.resolve(import.meta.dirname, '../..')
export const npmFiles = {
  manifest: 'package.json',
  lock: 'package-lock.json',
} as const

export function repoPaths(root = repoRoot) {
  const locks = path.join(root, '.config/security-tools')
  return {
    root,
    gitmodules: path.join(root, '.gitmodules'),
    upstream: path.join(root, 'upstream'),
    manifest: path.join(locks, 'manifest.json'),
    agentshield: path.join(locks, 'agentshield'),
    locks,
    pythonLock: (name: string) => path.join(locks, name + '.txt'),
  }
}
