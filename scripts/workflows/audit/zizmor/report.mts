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
    return `${annotation}. Use a safer event or ask for a trigger review. Keep PR code out of jobs with secrets or write access.`
  }
  const fix = fixes?.find(item => item.disposition === 'safe')
  const hint = fix ? `Suggested fix — ${fix.title}.` : 'See the rule guide for a fix.'
  return `${desc} — ${annotation}. ${hint}`
}

function report(findings: Finding[]) {
  if (!Array.isArray(findings) || !findings.length) {
    throw new Error('Expected a non-empty zizmor report.')
  }
  let first = ''
  for (const finding of findings) {
    const { ident, url, locations } = finding
    const primary = locations.find(loc => loc.symbolic.kind === 'Primary')
    if (!primary) throw new Error('Missing zizmor finding location.')
    const file = primary.symbolic.key.Local.verbatim_path
    const line = primary.concrete.location.start_point.row + 1
    if (!Number.isSafeInteger(line) || line < 1) throw new Error('Invalid zizmor line number.')
    const name = escapeData(file).replaceAll(':', '%3A').replaceAll(',', '%2C')
    const message = escapeData(
      `${file}:${line} [${ident}] ${guidance(finding, primary.symbolic.annotation)} ${url}`,
    )
    console.log(`::error file=${name},line=${line}::${message}`)
    first ||= message
  }
  return first
}

const [phase, status] = process.argv.slice(2)
const output = process.env.GITHUB_OUTPUT
let reason = `Scanner stopped with exit code ${status}. Open "Audit workflow security" and find the first error after "Running the ${phase} zizmor scan".`
// zizmor returns 13 for medium findings and 14 for high findings.
if (status === '13' || status === '14') {
  try {
    reason = report(JSON.parse(readFileSync(0, 'utf8')))
  } catch {
    reason = `Could not read the zizmor findings (exit ${status}). Check that the pinned zizmor version writes json-v1 in SocketDev/workflows.`
  }
}
console.log(`The ${phase} zizmor scan failed. ${reason}`)
if (output) appendFileSync(output, `${phase}_reason=${reason}\n`)
