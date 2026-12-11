import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'

export async function projectClaudeFiles(
  source: string,
  files: string,
  destination: string,
) {
  const root = await fs.realpath(source)
  // An empty destination prevents existing links from redirecting writes.
  await fs.mkdir(destination)
  const names = (await fs.readFile(files, 'utf8')).split('\0').filter(Boolean)
  for (const name of names) {
    // The input list comes from git ls-files. A tracked entry may be a link.
    const entry = path.join(root, name)
    const original = await fs.realpath(entry)
    if (!original.startsWith(root + path.sep)) {
      throw new Error('Claude input points outside the checkout: ' + name)
    }
    if (original !== entry) {
      const relative = path.relative(root, original)
      execFileSync(
        'git',
        ['--literal-pathspecs', 'ls-files', '--error-unmatch', '--', relative],
        { cwd: root, stdio: 'ignore' },
      )
    }
    if (!(await fs.stat(original)).isFile()) {
      // A submodule or directory link does not itself contain file data.
      continue
    }
    const target = path.join(destination, name)
    await fs.mkdir(path.dirname(target), { recursive: true })
    await fs.copyFile(original, target)
  }
}

if (import.meta.main) {
  const [source, files, destination] = process.argv.slice(2)
  await projectClaudeFiles(source, files, destination)
}
