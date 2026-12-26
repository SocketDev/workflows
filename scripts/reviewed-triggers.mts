import { createHash } from 'node:crypto'
import { lstatSync, readdirSync, readFileSync, writeFileSync } from 'node:fs'
import path from 'node:path'

import { repoRoot } from './paths/repo.mts'

type Review = { current: string; next?: string }

// Each key identifies one repository and workflow path. `next` holds a reviewed
// change that has not merged yet, so both versions pass until it does.
const reviewedFiles = new Map<string, Review>([
  [
    'b144fe48ae1eab9cff40db306047fe179a4414a74507050c7495d426c50624e6',
    { current: '6d8c8b6fb96fa264949e435070466112cdeafd0ced4a4d6f98ab656e657d3896' },
  ],
  [
    '6730c5a7c6ed188d2dd8f5a6847d3e48afd8567085b30460100bfc8418b1751f',
    { current: 'e3d9bae6760acf81e5ccd1d19141f977800633a46a39c3c33d035297b6439de1' },
  ],
  [
    '475875a8297edfc1fdd941b0e2dae37abd592477945476a89d775a90dee29328',
    {
      current: 'fdc87ea361df32cb23e854abf00b3b1642813a86c415878c46381bd18e85afd2',
      next: 'a39e24b5027cea6f7157d71828c50ec7e089a4f95850c2afdc2bc2b439b61761',
    },
  ],
  [
    '6a5fb5da63096cfe6238ec667675c6513a82c8814b9e62581c21f7e190f67d2d',
    { current: 'b8f5fee3e34b5c90cd30a766faf74635dd04665a191ceef0e7d3bc9d9ab1d1cf' },
  ],
])

const nul = Buffer.of(0)

function sha256(...parts: Buffer[]) {
  const hash = createHash('sha256')
  for (const part of parts) {
    hash.update(part)
  }
  return hash.digest('hex')
}

function approvedCopies(repository: string) {
  const copies = new Map<string, string>()
  if (repository.split('/', 1)[0]?.toLowerCase() === 'socketdev') {
    const directory = path.join(repoRoot, 'approved-workflows')
    for (const entry of readdirSync(directory, { withFileTypes: true })) {
      if (entry.isFile() && /\.ya?ml$/u.test(entry.name)) {
        const contents = readFileSync(path.join(directory, entry.name))
        copies.set(entry.name, sha256(Buffer.from(entry.name), nul, contents))
      }
    }
  }
  return copies
}

export function partition(
  inputs: string,
  repository: string,
  reviewed = reviewedFiles,
) {
  const repo = Buffer.from(repository)
  const copies = approvedCopies(repository)
  const data = readFileSync(inputs)
  const regular: Buffer[] = []
  const matched: Buffer[] = []
  // Git paths are byte strings. Preserve them when splitting scanner inputs.
  let start = 0
  while (start < data.length) {
    const end = data.indexOf(0, start)
    if (end === -1) {
      throw new Error('Expected NUL-terminated workflow paths.')
    }
    const file = data.subarray(start, end)
    start = end + 1
    if (!file.length) {
      continue
    }

    const filename = file.subarray(file.lastIndexOf(47 /* / */) + 1)
    const copyDigest = copies.get(filename.toString())
    const review = reviewed.get(sha256(repo, nul, file))
    let approved = false
    // lstat rejects symlinks even if their targets contain approved bytes.
    if ((copyDigest || review) && lstatSync(file).isFile()) {
      const contents = readFileSync(file)
      const digest = sha256(contents)
      approved =
        (copyDigest !== undefined &&
          sha256(filename, nul, contents) === copyDigest) ||
        digest === review?.current ||
        digest === review?.next
    }
    const output = approved ? matched : regular
    output.push(file, nul)
  }

  const { dir, name } = path.parse(inputs)
  writeFileSync(path.join(dir, name + '.reviewed'), Buffer.concat(matched))
  writeFileSync(inputs, Buffer.concat(regular))
}

if (import.meta.main) {
  const inputs = process.argv[2]
  const repository = process.env['GITHUB_REPOSITORY']
  if (!inputs || !repository) {
    throw new Error('Expected an input list and GITHUB_REPOSITORY.')
  }
  partition(inputs, repository)
}
