# AgentShield

This folder holds the files we use to pack AgentShield for CI.

- [package.json](package.json) sets the version of `ecc-agentshield` and the three pins below.
- [package-lock.json](package-lock.json) lists the exact files to fetch and their hashes.

The [build script](../../../scripts/agentshield/package.sh) runs `npm ci`.
It packs `node_modules` in `agentshield.tar.gz`. Other repos can use a
cached copy or fetch it from GHCR. If they can't get it, they run `npm ci`.
A bad hash stops the job. This repo runs `npm ci` in its test step.

## Dependency overrides

A Socket scan flagged three packages in the install.
We set these versions in [package.json](package.json).

| Package | From | To | Why |
| --- | --- | --- | --- |
| [`zod`](https://socket.dev/npm/package/zod/overview/3.25.76) | `3.25.76` | `4.6.7` | A large input could [use up memory](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5). |
| [`glob`](https://socket.dev/npm/package/glob/overview/11.1.0) | `11.1.0` | `14.0.7` | The author no longer supports the old release. |
| `formdata-node` | `4.4.1` | `6.0.3` | Drops [`node-domexception@1.0.0`](https://socket.dev/npm/package/node-domexception/overview/1.0.0), which its author retired. |

The weekly job checks the [tools in the manifest](../manifest.json).
It keeps these three pins as is. Check them by hand when you bump AgentShield.
