import { spawnSync } from 'node:child_process'
import { mkdirSync, writeFileSync } from 'node:fs'
import path from 'node:path'
import { expect, test } from 'vitest'
import { temporaryRepo } from '../../helpers/repo.mts'

const scanner = process.env.ZIZMOR_FIXTURE_BIN ?? ''

test.skipIf(!scanner).each([
  ['pull_request', 0, []],
  ['pull_request_target', 14, ['dangerous-triggers']],
])('scans a PR preview with the %s trigger', async (event, exitCode, findings) => {
  const { root } = await temporaryRepo()
  const file = '.github/workflows/preview.yml'
  mkdirSync(path.join(root, '.github/workflows'), { recursive: true })
  writeFileSync(path.join(root, file), `name: Preview
on:
  ${event}:
    types: [labeled]
permissions: {}
jobs:
  build:
    if: github.event.pull_request.head.repo.full_name == github.repository
    runs-on: ubuntu-latest
    permissions:
      contents: read
    steps:
      - run: printf 'Build preview package\\\\n'
  publish:
    needs: build
    runs-on: ubuntu-latest
    permissions:
      id-token: write
    steps:
      - run: printf 'Publish preview package\\\\n'
`)
  const result = spawnSync(scanner, [
    '--offline', '--no-config', '--no-ignores',
    '--min-severity', 'medium', '--format', 'json-v1', '--', file,
  ], { cwd: root, encoding: 'utf8' })
  expect(result.error).toBeUndefined()
  expect(result.status, result.stderr).toBe(exitCode)
  expect(JSON.parse(result.stdout).map((finding: { ident: string }) => finding.ident))
    .toEqual(findings)
})
