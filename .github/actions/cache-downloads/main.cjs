// GitHub supplies the cache service credentials to JavaScript actions.
const { execFileSync } = require('node:child_process')
const path = require('node:path')

// Use the pinned job image’s interpreter, independent of the scanner venv.
const python =
  process.env.RUNNER_OS === 'Linux' ? '/usr/local/bin/python3.12' : 'python3.12'
const script = path.join(__dirname, 'cache.py')
execFileSync(python, ['-I', '-B', '-S', script], { stdio: 'inherit' })
