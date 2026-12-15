import { execFileSync } from 'node:child_process'
import { promises as fs } from 'node:fs'
import path from 'node:path'

// Wheelhouse used these two literal bearer values in fixtures. Never exempt
// a whole line or replace a marker embedded in another credential.
export function normalizeFixtureBearers(text: string) {
  return text.replace(/(["'])Bearer socket-(?:lib-)?test-fake-token\1/g, '$1Bearer YOUR_TOKEN_HERE$1')
}

// Match AgentShield's project-relative hook paths without evaluating shell code.
export function hookPaths(settings: string, content: string) {
  const base = path.dirname(settings).replace(/(?:^|\/)(?:\.claude(?:\/hooks)?|hooks)$/, '')
  const paths = new Set<string>()
  function addPath(value: string) {
    const file = value.replace(/^\$(?:\{(CLAUDE_PROJECT_DIR|CLAUDE_PLUGIN_ROOT|PWD)\}|CLAUDE_PROJECT_DIR|CLAUDE_PLUGIN_ROOT|PWD)\//, '')
    const name = path.join(base, file)
    if (!/^[a-z0-9_./-]+$/i.test(file) || !/^[a-z0-9_./-]+$/i.test(name)) {
      throw new Error('Unsupported hook path in ' + settings)
    }
    if (path.isAbsolute(file) || name === '..' || name.startsWith('../')) {
      throw new Error('Cannot inspect hook path in ' + settings)
    }
    paths.add(name)
  }
  function visit(entry: unknown) {
    if (!entry || typeof entry !== 'object') return
    for (const [key, value] of Object.entries(entry)) {
      if (key === 'args' && Array.isArray(value)) {
        for (const arg of value) {
          if (typeof arg === 'string' && !arg.startsWith('-') &&
              /\.(?:sh|bash|zsh|[cm]?[jt]s|py|rb)$/i.test(arg)) {
            addPath(arg)
          }
        }
      } else if (typeof value !== 'string') {
        visit(value)
      } else if (key === 'command' || key === 'hook') {
        for (const match of value.matchAll(/(?:^|[\s"'=;|&()])([^\s"';|&()]+\.(?:sh|bash|zsh|[cm]?[jt]s|py|rb))(?=$|[\s"';|&()])/gi)) {
          addPath(match[1])
        }
      }
    }
  }
  visit(JSON.parse(content).hooks)
  return paths
}

function readTrackedFile(root: string, name: string, kind: string) {
  // Read the event tree directly, including blobs absent from a sparse checkout.
  const options = { cwd: root, stdio: 'pipe' as const }
  const entry = execFileSync('git', [
    '--literal-pathspecs', 'ls-tree', '-z', 'HEAD', '--', name,
  ], options).toString()
  const blob = /^100(?:644|755) blob ([a-f0-9]+)\t/.exec(entry)
  if (!blob) throw new Error('Expected a tracked regular ' + kind + ': ' + name)
  return execFileSync('git', ['cat-file', 'blob', blob[1]], options)
}

export async function projectHook(root: string, destination: string, name: string) {
  if (path.isAbsolute(name) || name.split(path.sep).includes('..')) {
    throw new Error('Hook must stay inside the checkout')
  }
  const content = readTrackedFile(root, name, 'hook script')
  const target = path.join(destination, name)
  await fs.mkdir(path.dirname(target), { recursive: true })
  await fs.writeFile(target, content)
}

function expandAgentRules(name: string, text: string, readRules: () => string) {
  if (!/^(?:\.claude\/)?CLAUDE(?:\.local)?\.md$/.test(name)) {
    return text
  }
  const relativePath = name.startsWith('.claude/')
    ? String.raw`\.\./AGENTS\.md`
    : String.raw`(?:\./)?AGENTS\.md`
  const reference = String.raw`(?<![\w@./\\-])@${relativePath}(?![\w/\\-]|\.[\w.])`
  const codeSpan = String.raw`(?<![\\\x60])(\x60+)(?!\x60)[\s\S]*?(?<!\x60)\1(?!\x60)`
  const inlineComment = String.raw`<!--[\s\S]*?(?:-->|$)`
  const token = new RegExp(String.raw`${codeSpan}|${inlineComment}|(${reference})`, 'g')
  let fence: string | undefined
  let comment = false
  let prose = ''
  const output: string[] = []
  function flushProse() {
    output.push(prose.replace(token, (match, _ticks, imported) =>
      imported ? readRules().replace(/\r?\n$/, '') : match,
    ))
    prose = ''
  }
  for (const rawLine of text.split(/(?<=\n)/)) {
    const line = rawLine.replace(/\r?\n$/, '')
    if (comment || (!fence && /^ {0,3}<!--/.test(line))) {
      flushProse()
      comment = !line.includes('-->')
      output.push(rawLine)
      continue
    }
    const marker = /^ {0,3}(\x60{3,}|~{3,})(.*)$/.exec(line)
    if (fence) {
      if (marker && marker[1].startsWith(fence) && !marker[2].trim()) {
        fence = undefined
      }
      output.push(rawLine)
    } else if (marker && (!marker[1].startsWith('\x60') || !marker[2].includes('\x60'))) {
      flushProse()
      fence = marker[1]
      output.push(rawLine)
    } else if (/^\s*$/.test(line)) {
      flushProse()
      output.push(rawLine)
    } else {
      prose += rawLine
    }
  }
  flushProse()
  return output.join('')
}

export async function projectClaudeFiles(
  source: string,
  files: string,
  destination: string,
) {
  const root = await fs.realpath(source)
  // An empty destination prevents existing links from redirecting writes.
  await fs.mkdir(destination)
  const names = (await fs.readFile(files, 'utf8')).split('\0').filter(Boolean)
  const hooks = new Set<string>()
  let agentRules: string | undefined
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
    const hookConfig = /(?:^|\/)(?:\.claude\/settings(?:\.local)?|hooks\/hooks)\.json$/.test(name)
    if (/\.(?:json|md)$/i.test(name)) {
      const text = await fs.readFile(original, 'utf8')
      // AgentShield understands $CLAUDE_PROJECT_DIR but not its shell fallback.
      const projected = hookConfig
        ? text.replaceAll('${CLAUDE_PROJECT_DIR:-.}/', '$CLAUDE_PROJECT_DIR/')
        : expandAgentRules(name, text, () =>
            agentRules ??= readTrackedFile(root, 'AGENTS.md', 'Claude import').toString('utf8'),
          )
      await fs.writeFile(target, normalizeFixtureBearers(projected))
      if (hookConfig) {
        for (const hook of hookPaths(name, projected)) {
          hooks.add(hook)
        }
      }
    } else {
      await fs.copyFile(original, target)
    }
  }
  if (agentRules !== undefined) {
    const importsDestination = destination + '-imports'
    await fs.mkdir(importsDestination)
    await fs.writeFile(
      path.join(importsDestination, 'AGENTS.md'),
      normalizeFixtureBearers(agentRules),
    )
  }
  for (const hook of hooks) {
    await projectHook(root, destination, hook)
  }
  if (hooks.size > 0) {
    // AgentShield 1.6 discovers script paths in command strings only.
    await fs.writeFile(path.join(destination, 'settings.json'), JSON.stringify({
      hooks: {
        PreToolUse: [{
          hooks: [...hooks].map(hook => ({ type: 'command', command: './' + hook })),
        }],
      },
    }), { flag: 'wx' })
  }
}

if (import.meta.main) {
  const [source, files, destination] = process.argv.slice(2)
  await projectClaudeFiles(source, files, destination)
}
