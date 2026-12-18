# Workflows

- Give each workflow one task. Pick the right events. Show which jobs
  must run first. Reuse shared workflows and composite actions.
- Use `.yml` or `.yaml`, two spaces, and `kebab-case` names. Use one style
  for quotes and lists. Explain hard steps and rules.
- Set each variable only where you need it. Pass files as artifacts.
  Cache inputs you checked. Run jobs side by side when they can run alone.
- Test each Node.js version we support. Keep `tsgo` in place.
- For jobs on more than one OS, test Windows and POSIX shells.
  Check paths, env vars, and file tasks on each. Keep what works
  unless the user asks for a break in support.
