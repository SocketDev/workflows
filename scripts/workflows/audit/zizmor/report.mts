import { appendFileSync, readFileSync } from 'node:fs'

type Location = {
  symbolic: {
    kind: string
    key: { Local: { verbatim_path: string } }
    annotation: string
  }
  concrete: { location: { start_point: { row: number } } }
}

type Finding = {
  ident: string
  desc: string
  url: string
  locations: Location[]
  fixes?: { title: string; disposition: string }[]
}

function escapeData(value: string) {
  return value.replaceAll('%', '%25').replaceAll('\r', '%0D').replaceAll('\n', '%0A')
}

function guidance({ ident, desc, fixes }: Finding, annotation: string) {
  if (ident === 'artipacked') {
    return 'If later Git steps do not need the token, set persist-credentials: false under with in actions/checkout. If they do, check the pinned version and which files get uploaded.'
  }
  if (ident === 'dangerous-triggers') {
    const review = process.env.AUDIT_REVIEW || 'Ask for a trigger review if you need this event.'
    return `${annotation}. Use a safer event. Keep PR code out of jobs with secrets or write access. ${review}`
  }
  const fix = fixes?.find(item => item.disposition === 'safe')
  const hint = fix ? `Suggested fix — ${fix.title}.` : 'See the rule guide for a fix.'
  return `${desc} — ${annotation}. ${hint}`
}

function annotate(finding: Finding) {
  const { ident, url, locations } = finding
  const primary = locations.find(loc => loc.symbolic.kind === 'Primary')
  if (!primary) throw new Error('Missing zizmor finding location.')
  const file = primary.symbolic.key.Local.verbatim_path
  const row = primary.concrete.location.start_point.row
  if (!file || !ident || !url || !Number.isSafeInteger(row) || row < 0) {
    throw new Error('Invalid zizmor finding.')
  }
  const line = row + 1
  const name = escapeData(file).replaceAll(':', '%3A').replaceAll(',', '%2C')
  const message = escapeData(
    `${file}:${line} [${ident}] ${guidance(finding, primary.symbolic.annotation)} ${url}`,
  )
  console.log(`::error file=${name},line=${line}::${message}`)
  return message
}

function readFindings(): Finding[] {
  try {
    const findings = JSON.parse(readFileSync(0, 'utf8'))
    if (Array.isArray(findings)) return findings
  } catch {
    // A truncated report must still fail the scan.
  }
  return []
}

const [phase, status] = process.argv.slice(2)
const output = process.env.GITHUB_OUTPUT
let reason = ''
// zizmor returns 13 for medium findings and 14 for high findings.
if (status === '13' || status === '14') {
  let skipped = 0
  for (const finding of readFindings()) {
    try {
      const message = annotate(finding)
      reason ||= message
    } catch {
      skipped++
    }
  }
  if (!reason) {
    reason = `Could not read the zizmor findings (exit ${status}). Check that the pinned zizmor version writes json-v1 in SocketDev/workflows.`
  } else if (skipped) {
    console.log(`::warning::Unreadable zizmor alerts: ${skipped}. Check the json-v1 report format in SocketDev/workflows.`)
  }
} else {
  reason = `Scanner stopped with exit code ${status}. Open "Audit workflow security" and find the first error after "Running the ${phase} zizmor scan".`
}
console.log(`The ${phase} zizmor scan failed.`)
if (output) appendFileSync(output, `${phase}_reason=${reason}\n`)
