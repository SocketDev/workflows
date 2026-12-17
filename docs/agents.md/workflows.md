# Workflows

- Give each workflow one purpose. Pick the right triggers and make job
  dependencies clear. Reuse shared workflows and composite actions.
- Use `.yml` or `.yaml`, two spaces, and kebab-case names. Keep quotes and
  lists consistent. Explain complex steps and conditions.
- Scope environment variables narrowly. Use artifacts to pass files between
  jobs. Cache verified inputs and run independent jobs in parallel.
- Keep supported Node versions in the test matrix. Keep `tsgo` in place.
- For cross-platform jobs, test Windows and POSIX shells, paths, environment
  variables, and file operations. Preserve compatibility unless asked to break it.
