# Test a change

1. [Run the tests](../../README.md#run-tests). Use `yamllint .github/workflows/`
   if you have it. Use `act` for jobs it supports.
2. Push to a branch. Check the scan results, run time, and errors
   before you merge. Roll out changes in small steps.
3. Start with the first failed step. Check token rights and cache keys.
   See what changed on the runner. Clear only stale caches.
