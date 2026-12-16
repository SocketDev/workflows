import { readFileSync } from 'node:fs'
import path from 'node:path'
import { parse } from 'yaml'
import { repoRoot } from '../../scripts/paths/repo.mts'

type Step = {
  name: string
  id?: string
  if?: string
  'continue-on-error'?: boolean
  run: string
  env?: Record<string, string>
  'working-directory'?: string
}
const workflow = parse(
  readFileSync(
    path.join(repoRoot, '.github/workflows/audit-gha-workflows.yml'),
    'utf8',
  ),
)
const steps: Step[] = [...workflow.jobs.zizmor.steps, ...workflow.jobs.skills.steps]

export function workflowStep(name: string): Step {
  const step = steps.find((step) => step.name === name)
  if (!step) throw new Error(`Unknown workflow step: ${name}`)
  return step
}
