# SocketDev/workflows PR 35 quality review

The review covered the proposed enterprise workflow, its local cache action,
maintenance scripts, lockfiles, tests and PR description against `master`.

| Pass | Finding and disposition |
| --- | --- |
| 1. Enterprise checkout | Verified the ruleset uses the audit workflow from `master`. The cross-repo test checks the event commit and tool-source commit separately. |
| 2. Scanner discovery | Fixed missed action manifests, nested Claude/MCP files and untracked Actions lockfiles. Restricted workflow discovery to GitHub's workflow directory layout. |
| 3. Scanner inputs | Check selected Actions inputs and scanner config links. Materialize tracked Claude config as regular files for AgentShield. Linked config must resolve to a tracked file in the consumer checkout. |
| 4. Failure reporting | Enabled Bash pipeline failure reporting. The first failed scanner invocation stops later batches and scanners. SkillSpector checks one skill at a time. |
| 5. Release age | Enforced a seven-day minimum for direct and transitive scanner dependencies. Registry checks found 22 too-new artifacts before regeneration and zero among the 139 checked afterward. |
| 6. Update failures | Stage all requested scanner locks until every resolution and integrity check succeeds. Added a regression test for failure on a later tool. |
| 7. Cache protocol | Matched GitHub's service URL and read/write modes. Restricted authorization to the original service request. A rejected cached wheel set gets one retry from the pinned download URLs. |
| 8. Cache isolation | Use the Ubuntu runner's isolated Python for cache access, independent of scanner packages. Tested damaged content and the runner's read-only and write-only modes against a loopback service. |
| 9. Upstream references | Refresh the local tag and Git fetch configuration together. Protect untracked local edits even when Git status normally hides them. Checked the three pinned shallow clones. |
| 10. Integration and performance | Ran the test lanes, pinned workflow scanners on Linux and a real four-scanner consumer fixture with cold and warm cache states. The PR includes the local timings. |

The proposed workflow's GitHub-hosted cache remains unverified. The required
hosted job on this PR uses the workflow from master. After the CLAUDE.md update,
AgentShield reported zero warnings and one informational finding.
SkillSpector checks each tracked skill. AgentShield checks selected Claude
configuration and co-located hooks. A hook script elsewhere in the tree is
outside that scan unless it also matches a selected path.
