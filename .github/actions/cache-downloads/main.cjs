// GitHub supplies the cache service credentials to JavaScript actions.
const { execFileSync } = require('node:child_process')
const path = require('node:path')

// Use the interpreter the workflow verified before restoring downloads.
const python = process.env.AUDIT_PYTHON || 'python3.12'
const script = path.join(__dirname, 'cache.py')
execFileSync(python, ['-I', '-B', '-S', script], { stdio: 'inherit' })
