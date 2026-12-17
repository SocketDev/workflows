# Test a change

1. Follow [Run tests](../../README.md#run-tests). Check YAML with
   `yamllint .github/workflows/` if available. Use `act` where supported.
2. Push to a branch. Check the scan results, run time, and error messages
   before merging. Roll out changes in small steps.
3. If a job fails, start with the first failed step. Check token access,
   cache keys, and runner differences. Clear a cache only if it is stale.
