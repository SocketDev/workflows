import { expect, test } from 'vitest'
import { eligibleVersions } from '../../../scripts/plan-security-tool-updates.mts'

test('selects the newest stable version at or before the cutoff', () => {
  const cutoff = Date.parse('2026-12-08T12:00:00Z')
  const releases = [
    { version: '1.9.9', publishedAt: '2026-12-01T00:00:00Z' },
    { version: '1.10.0', publishedAt: '2026-12-08T12:00:00Z' },
    { version: '2.0.0', publishedAt: '2026-12-08T12:00:01Z' },
    { version: '3.0.0-rc.1', publishedAt: '2026-12-01T00:00:00Z' },
    { version: '3.0.0', publishedAt: 'unknown' },
  ]
  expect(eligibleVersions('1.9.8', releases, cutoff)).toEqual(['1.10.0', '1.9.9'])
  expect(eligibleVersions('1.10.0', releases, cutoff)).toEqual([])
})

test('waits for the newest compatible file for each version', () => {
  const cutoff = Date.parse('2026-12-08T12:00:00Z')
  const releases = [
    { version: '1.1.0', publishedAt: '2026-12-07T00:00:00Z' },
    { version: '1.1.0', publishedAt: '2026-12-08T12:00:00Z' },
    { version: '1.2.0', publishedAt: '2026-12-01T00:00:00Z' },
    { version: '1.2.0', publishedAt: '2026-12-08T12:00:01Z' },
    { version: '1.3.0', publishedAt: '2026-12-01T00:00:00Z' },
    { version: '1.3.0', publishedAt: 'unknown' },
  ]
  expect(eligibleVersions('1.0.0', releases, cutoff)).toEqual(['1.1.0'])
  expect(eligibleVersions('1.0.0', releases.toReversed(), cutoff)).toEqual(['1.1.0'])
})
