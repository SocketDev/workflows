# AgentShield

This directory is the npm project used to build the AgentShield archive for
workflow audits. [`package.json`](package.json) pins `ecc-agentshield` and its
dependency overrides. [`package-lock.json`](package-lock.json) pins the exact
tarball URLs and integrity hashes for AgentShield and its dependencies.

The [packaging script](../../../scripts/agentshield/package.sh) installs the
locked tree with `npm ci` and packs it into `agentshield.tar.gz`. Other repos
fetch it from GHCR. If the download fails, they run `npm ci`. A bad hash stops
the job. This repo runs `npm ci` on each audit.

## Dependency overrides

A Socket scan flagged dependencies in AgentShield’s npm install. We set
these overrides in [package.json](package.json).

- `zod` from `3.25.76` to `4.6.7`. The old version had a high-severity
  memory exhaustion advisory.
  [Zod on Socket](https://socket.dev/npm/package/zod/overview/3.25.76) ·
  [GHSA-mrhx-c7xc-m3w5](https://github.com/advisories/GHSA-mrhx-c7xc-m3w5)
- `glob` from `11.1.0` to `14.0.7`. The maintainer deprecated the old version.
  [glob on Socket](https://socket.dev/npm/package/glob/overview/11.1.0)
- `formdata-node` from `4.4.1` to `6.0.3`. The upgrade removes the deprecated
  `node-domexception@1.0.0` dependency.
  [node-domexception on Socket](https://socket.dev/npm/package/node-domexception/overview/1.0.0)
