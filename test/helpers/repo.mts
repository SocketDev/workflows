import { promises as fs } from 'node:fs'
import os from 'node:os'
import path from 'node:path'
import { onTestFinished } from 'vitest'
import { repoPaths } from '../../scripts/paths/repo.mts'

export async function temporaryRepo() {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'workflow-test-'))
  onTestFinished(() => fs.rm(root, { recursive: true, force: true }))
  return repoPaths(root)
}
