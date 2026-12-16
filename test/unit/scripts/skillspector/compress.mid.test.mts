import { execFileSync } from 'node:child_process'
import path from 'node:path'
import { zstdDecompressSync } from 'node:zlib'
import { expect, test } from 'vitest'
import { repoRoot } from '../../../../scripts/paths/repo.mts'

test('packs the same bytes twice without a system zstd', () => {
  const script = path.join(repoRoot, 'scripts/skillspector/compress.mts')
  const input = Buffer.from('SkillSpector\0'.repeat(65536))
  const pack = () => execFileSync(process.execPath, [script], {
    input, env: { PATH: '' },
  })
  const archive = pack()
  expect(pack()).toEqual(archive)
  expect(zstdDecompressSync(archive).equals(input)).toBe(true)

  // The last four bytes hold the frame checksum.
  archive[archive.length - 1] ^= 1
  expect(() => zstdDecompressSync(archive)).toThrow()
})
