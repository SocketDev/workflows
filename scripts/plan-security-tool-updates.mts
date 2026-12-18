import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import { repoPaths } from './paths/repo.mts'
import { pythonWheelPlatforms, releaseAgeMs } from './update-security-tools.mts'

type Release = { version: string; publishedAt: string }
type Pin = { name: string; version: string; ecosystem: 'npm' | 'PyPI' }

const stableVersion = /^(0|[1-9]\d*)\.(0|[1-9]\d*)\.(0|[1-9]\d*)$/

function compareVersions(a: string, b: string) {
  const [majorA, minorA, patchA] = a.split('.').map(Number)
  const [majorB, minorB, patchB] = b.split('.').map(Number)
  return majorA - majorB || minorA - minorB || patchA - patchB
}

export function eligibleVersions(current: string, releases: Release[], cutoff: number) {
  const latestUploads = new Map<string, number>()
  for (const { version, publishedAt } of releases) {
    const latest = latestUploads.get(version) ?? -Infinity
    latestUploads.set(version, Math.max(latest, Date.parse(publishedAt)))
  }
  return [...latestUploads]
    .filter(([version, uploaded]) =>
      stableVersion.test(version) && uploaded <= cutoff && compareVersions(version, current) > 0,
    )
    .map(([version]) => version)
    .sort((a, b) => compareVersions(b, a))
}

async function fetchJson(url: string, init?: RequestInit) {
  const response = await fetch(url, { ...init, signal: AbortSignal.timeout(30_000) })
  if (!response.ok) throw new Error(`${new URL(url).host} returned HTTP ${response.status}`)
  return response.json()
}

const wheelFilter = `
import json
import sys
from pip._vendor.packaging.specifiers import SpecifierSet
from pip._vendor.packaging.tags import compatible_tags, cpython_tags
from pip._vendor.packaging.utils import parse_wheel_filename

data = json.load(sys.stdin)
platforms = data["platforms"]
tags = set(cpython_tags((3, 12), abis=["cp312"], platforms=platforms))
tags.update(compatible_tags((3, 12), interpreter="cp312", platforms=platforms))
python = ".".join(map(str, sys.version_info[:3]))
releases = []
for version, files in data["releases"].items():
    for file in files:
        if file["packagetype"] != "bdist_wheel" or file["yanked"]:
            continue
        if not SpecifierSet(file["requires_python"] or "").contains(python):
            continue
        if tags.isdisjoint(parse_wheel_filename(file["filename"])[3]):
            continue
        releases.append({"version": version, "publishedAt": file["upload_time_iso_8601"]})
json.dump(releases, sys.stdout)
`

async function listReleases(pin: Pin): Promise<Release[]> {
  const name = encodeURIComponent(pin.name)
  if (pin.ecosystem === 'npm') {
    const { time, versions }: {
      time: Record<string, string>
      versions: Record<string, { deprecated?: string }>
    } = await fetchJson(`https://registry.npmjs.org/${name}`)
    return Object.entries(versions).flatMap(([version, info]) =>
      info.deprecated ? [] : [{ version, publishedAt: time[version] }],
    )
  }
  const { releases } = await fetchJson(`https://pypi.org/pypi/${name}/json`)
  return JSON.parse(execFileSync('python3.12', ['-I', '-c', wheelFilter], {
    input: JSON.stringify({ releases, platforms: pythonWheelPlatforms }),
    encoding: 'utf8',
  }))
}

async function queryAdvisoryBatch(pins: Pin[]) {
  const { results }: { results: { vulns?: { id: string }[]; next_page_token?: string }[] } =
    await fetchJson('https://api.osv.dev/v1/querybatch', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        queries: pins.map(({ name, ecosystem, version }) => ({ package: { name, ecosystem }, version })),
      }),
    })
  if (results.length !== pins.length) throw new Error('OSV returned an incomplete result')
  return results.map(result => {
    const ids = (result.vulns ?? []).map(({ id }) => {
      if (!/^[a-z0-9][a-z0-9._-]*$/i.test(id)) throw new Error('Invalid OSV advisory ID')
      return id
    })
    if (result.next_page_token && !ids.length) throw new Error('OSV omitted advisory IDs')
    return ids
  })
}

async function queryAdvisories(pins: Pin[]) {
  const advisories: string[][] = []
  for (let offset = 0; offset < pins.length; offset += 100) {
    advisories.push(...await queryAdvisoryBatch(pins.slice(offset, offset + 100)))
  }
  return advisories
}

async function main(planFile: string) {
  const { manifest } = repoPaths()
  const tools: Record<string, { version: string }> = JSON.parse(await fs.readFile(manifest, 'utf8'))
  const pins = Object.entries(tools).map(([name, tool]): Pin => {
    const version = tool?.version
    if (!/^[a-z0-9][a-z0-9.-]*$/.test(name) || typeof version !== 'string' || !stableVersion.test(version)) {
      throw new Error('Invalid scanner pin')
    }
    return { name, version, ecosystem: name === 'ecc-agentshield' ? 'npm' : 'PyPI' }
  })
  const cutoff = Date.now() - releaseAgeMs
  const candidates = await Promise.all(pins.map(async pin =>
    eligibleVersions(pin.version, await listReleases(pin), cutoff)
      .map(version => ({ ...pin, version })),
  ))
  const advisories = await queryAdvisories([...pins, ...candidates.flat()])
  const updates = []
  const notes = []
  let offset = pins.length
  for (const [index, pin] of pins.entries()) {
    const options = candidates[index]
    const currentAlerts = advisories[index]
    if (currentAlerts.length) notes.push(`- ${pin.name} ${pin.version}: ${currentAlerts.join(', ')}`)
    const candidate = options.find(({ version }, candidateIndex) => {
      const alerts = advisories[offset + candidateIndex]
      if (alerts.length) notes.push(`- Skipped ${pin.name} ${version}: ${alerts.join(', ')}`)
      return !alerts.length
    })
    offset += options.length
    if (!candidate) continue
    updates.push(pin.name)
    tools[pin.name].version = candidate.version
    notes.push(`- ${pin.name}: ${pin.version} → ${candidate.version}`)
  }
  if (updates.length) await fs.writeFile(manifest, JSON.stringify(tools, null, 2) + '\n')
  await fs.writeFile(planFile, updates.join('\n') + (updates.length ? '\n' : ''))
  console.log(notes.join('\n') || 'No tool updates found. OSV lists no alerts for the pinned tools.')
}

if (import.meta.main) {
  if (!process.argv[2]) throw new Error('Pass a path for the planned updates')
  await main(process.argv[2])
}
